/**
 * The computer entry's proofs (spec `computer-side-starts-alone` §8, C23a):
 * E1 (it boots alone and runs a turn against the space double), E3b (it
 * composes only the `infra` and `computer` steps, and the wire home of W20), E4 (one data directory, one
 * server) and E6 (loopback only), with Security's conditions C9 and C10.
 *
 * The instance lock is off under `NODE_ENV=test`, so each case that proves it
 * turns it on for itself through the parsed environment, and restores it.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server } from 'node:net';
import { ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { instanceLockPath } from '@dorkos/shared/instance-lock';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { StreamEvent } from '@dorkos/shared/types';
import { wireOriginOf, type TurnOrigin, type TurnStartRequest } from '@dorkos/shared/turn-port';
import { env } from '../env.js';
import { ComputerStartRefusedError, startComputer } from '../computer-entry.js';
import { createSpaceDouble, DOUBLE_BEARER } from '../startup/compose/__tests__/space-double.js';

const AGENT_ID = ulid();
const SERVER_DIR = fileURLToPath(new URL('../..', import.meta.url));
const HOLDER = fileURLToPath(new URL('./fixtures/hold-data-home.ts', import.meta.url));
const said = async function* (): AsyncGenerator<StreamEvent> {
  yield { type: 'text_delta', data: { text: 'done here' } };
  yield { type: 'done', data: {} };
};

let root: string;
let dorkHome: string;
let home: string;
const saved = {
  NODE_ENV: env.NODE_ENV,
  DORKOS_HOST: env.DORKOS_HOST,
  DORKOS_BOUNDARY: env.DORKOS_BOUNDARY,
  DORKOS_ALLOW_INSECURE_BIND: env.DORKOS_ALLOW_INSECURE_BIND,
};
const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'computer-entry-')));
  dorkHome = join(root, 'dork');
  home = join(root, 'agents', 'tide-reader');
  mkdirSync(home, { recursive: true });
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'home', '.claude'));
  mutableEnv.DORKOS_BOUNDARY = root;
});

afterEach(() => {
  Object.assign(mutableEnv, saved);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** Turn the instance lock on for one case: it is off under `NODE_ENV=test`. */
function withLock(): void {
  mutableEnv.NODE_ENV = 'production';
}

/** A first turn that opens a new chat, as the space face would hand it. */
function firstTurn(sessionId: string): TurnStartRequest {
  const origin: TurnOrigin = { kind: 'session-relay', newChat: true };
  return {
    runId: ulid(),
    attempt: 1,
    sessionId,
    content: 'read the tide table',
    tier: 'owner',
    origin,
    wireOrigin: wireOriginOf(origin),
    cwd: home,
    agentId: AGENT_ID,
  } as TurnStartRequest;
}

/**
 * Every listening server and child process this process still holds open. A
 * `net.Server`, which every http and https server extends, so no listener of
 * any kind slips past.
 */
function liveHandles(): { servers: Server[]; children: ChildProcess[] } {
  const handles = (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles();
  return {
    servers: handles.filter((h): h is Server => h instanceof Server && h.listening),
    children: handles.filter((h): h is ChildProcess => h instanceof ChildProcess),
  };
}

describe('E1: the computer entry runs a turn with only the space double behind it', () => {
  it('boots, takes the lock, serves health, runs a turn to its end, stops and lets go', async () => {
    withLock();
    const double = createSpaceDouble({ id: AGENT_ID, name: 'tide-reader', home });
    const runtime = new FakeAgentRuntime('test-mode').withScenarios([said]);
    runtime.getInternalSessionId.mockReturnValue(undefined);
    const before = liveHandles();
    const entry = await startComputer({
      home: 'in-process',
      ports: double.ports,
      dorkHome,
      port: 0,
      runtimes: [runtime],
      onRefused: 'throw',
    });
    expect(existsSync(instanceLockPath(dorkHome))).toBe(true);

    const health = await fetch(entry.healthUrl);
    expect(health.status).toBe(200);
    // C10: health names no agent, chat or run.
    expect(await health.json()).toEqual({ status: 'ok', side: 'computer' });

    // C9: every socket this boot opened listens on loopback.
    const opened = liveHandles().servers.filter((s) => !before.servers.includes(s));
    expect(opened.length).toBeGreaterThanOrEqual(2);
    for (const server of opened) {
      expect((server.address() as { address: string }).address).toBe('127.0.0.1');
    }

    // C10: a tool call's bearer is resolved by the space side, and its tool
    // server is asked of the space side. (C8's hold is proven in C23b.)
    const call = await fetch(entry.agentMcpUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${DOUBLE_BEARER}`,
        'content-type': 'application/json',
        'x-dorkos-connector-runtime': 'codex',
        'x-dorkos-connector-cwd': encodeURIComponent(home),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(call.ok).toBe(false);
    expect(double.resolved).toContain(DOUBLE_BEARER);

    const turn = firstTurn(crypto.randomUUID());
    const answer = await entry.turns.start(turn);
    expect(answer).toEqual({ accepted: true });
    const ended = await double.turnEnded(turn.runId);
    expect(ended).toMatchObject({ kind: 'ended', runId: turn.runId });
    expect(double.facts.map((f) => f.kind)).toContain('started');

    await entry.stop();
    expect(existsSync(instanceLockPath(dorkHome))).toBe(false);
    const after = liveHandles();
    expect(after.children.filter((c) => !before.children.includes(c))).toEqual([]);
    expect(after.servers.filter((s) => !before.servers.includes(s))).toEqual([]);
  });
});

describe('E3b: the computer entry composes only the infra and computer steps', () => {
  it('imports no other startup step or compose file but the wire home and its gate (W20)', () => {
    const source = readFileSync(new URL('../computer-entry.ts', import.meta.url), 'utf8');
    const steps = [...source.matchAll(/from '\.\/startup\/([^']+)'/gu)].map((m) => m[1]).sort();
    expect(steps).toEqual([
      'compose/computer-wire.js',
      'compose/computer.js',
      'compose/infra.js',
      'compose/real-runtime-gate.js',
    ]);
  });
});

describe('E4: one data directory, one server', () => {
  it('refuses the computer entry where the full server holds the lock', async () => {
    withLock();
    // The full server's own first step, in a process of its own: the lock
    // reads its own process's claim as one it may replace (a restart).
    const holder = spawn(process.execPath, ['--import', 'tsx', HOLDER], {
      cwd: SERVER_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        DORKOS_TEST_RUNTIME: 'true',
        DORK_HOME: dorkHome,
        HOME: join(root, 'home'),
        CLAUDE_CONFIG_DIR: join(root, 'home', '.claude'),
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        holder.stdout.on('data', (chunk: Buffer) => {
          if (chunk.toString().includes('held')) resolve();
        });
        holder.once('exit', (code) => reject(new Error(`the holder exited ${code}`)));
      });
      expect(JSON.parse(readFileSync(instanceLockPath(dorkHome), 'utf8')).pid).toBe(holder.pid);
      const double = createSpaceDouble({ id: AGENT_ID, name: 'tide-reader', home });
      await expect(
        startComputer({
          home: 'in-process',
          ports: double.ports,
          dorkHome,
          port: 0,
          runtimes: [],
          onRefused: 'throw',
        })
      ).rejects.toThrow(/Another DorkOS instance is already using this data directory/u);
    } finally {
      const exited = new Promise((resolve) => holder.once('exit', resolve));
      holder.kill('SIGTERM');
      await exited;
    }
  }, 60_000);
});

describe('E6: the computer entry listens on loopback only', () => {
  it.each(['0.0.0.0', '::', '192.168.4.20', 'localhost'])(
    'binds 127.0.0.1 when DORKOS_HOST is %s',
    async (host) => {
      mutableEnv.DORKOS_HOST = host;
      const double = createSpaceDouble({ id: AGENT_ID, name: 'tide-reader', home });
      const before = liveHandles().servers;
      const entry = await startComputer({
        home: 'in-process',
        ports: double.ports,
        dorkHome,
        port: 0,
        runtimes: [],
        onRefused: 'throw',
      });
      try {
        // The sockets themselves, not the addresses the entry reports.
        const opened = liveHandles().servers.filter((s) => !before.includes(s));
        expect(opened).toHaveLength(2);
        for (const server of opened)
          expect((server.address() as { address: string }).address).toBe('127.0.0.1');
      } finally {
        await entry.stop();
      }
    }
  );

  it('refuses to start when DORKOS_ALLOW_INSECURE_BIND is set, in every role', async () => {
    mutableEnv.DORKOS_ALLOW_INSECURE_BIND = true;
    const double = createSpaceDouble({ id: AGENT_ID, name: 'tide-reader', home });
    await expect(
      startComputer({
        home: 'in-process',
        ports: double.ports,
        dorkHome,
        port: 0,
        runtimes: [],
        onRefused: 'throw',
      })
    ).rejects.toBeInstanceOf(ComputerStartRefusedError);
    expect(existsSync(instanceLockPath(dorkHome))).toBe(false);
  });
});
