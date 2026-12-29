/**
 * D20 on the real computer entry (W20 S2): killed at each point between a
 * turn's start and its words reaching the runtime, it never leaves words
 * handed over with no `started` fact on disk; and after the restart nothing
 * runs until the home sends a fresh `turn.start`.
 */
import { spawn } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { StreamEvent } from '@dorkos/shared/types';
import { env } from '../env.js';
import { openComputerDb, startComputer } from '../computer-entry.js';
import { AGENT } from '../services/core/session-relay/rules-copy/__tests__/rules-fixture.js';
import { createSpaceDouble } from '../startup/compose/__tests__/space-double.js';
import { TestHome } from './fixtures/computer-entry-wire/home.js';

const SERVER_DIR = fileURLToPath(new URL('../..', import.meta.url));
const CHILD = fileURLToPath(new URL('./fixtures/computer-entry-wire/crash.ts', import.meta.url));
const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };
const savedBoundary = env.DORKOS_BOUNDARY;

let root: string;
let dorkHome: string;
let agentHome: string;
let pem: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'computer-entry-')));
  dorkHome = join(root, 'dork');
  agentHome = join(root, 'agents', 'tide-reader');
  mkdirSync(dorkHome, { recursive: true });
  mkdirSync(agentHome, { recursive: true });
  pem = generateKeyPairSync('ed25519').privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }) as string;
  writeFileSync(join(root, 'home.pem'), pem, { mode: 0o600 });
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'home', '.claude'));
  mutableEnv.DORKOS_BOUNDARY = root;
});

afterEach(() => {
  mutableEnv.DORKOS_BOUNDARY = savedBoundary;
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** Run the entry in its own process until it kills itself. */
async function crash(runId: string, at: string, handshake: boolean): Promise<void> {
  const child = spawn(process.execPath, ['--import', 'tsx', CHILD], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DORKOS_TEST_RUNTIME: 'true',
      DORKOS_BOUNDARY: root,
      DORK_HOME: dorkHome,
      CRASH_ROOT: root,
      CRASH_RUN: runId,
      CRASH_AT: at,
      HANDSHAKE: handshake ? '1' : '',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const signal = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('the entry never reached the crash point'));
    }, 40_000);
    child.once('exit', (code, by) => {
      clearTimeout(timer);
      resolve(by ?? code);
    });
  });
  expect(signal).toBe('SIGKILL');
}

/** The facts the crash left on disk, by kind. */
function factsOnDisk(): string[] {
  const db = openComputerDb(join(dorkHome, 'dork.db'));
  try {
    const rows = db.$client
      .prepare("SELECT body FROM computer_outbox WHERE kind = 'fact' ORDER BY id")
      .all() as { body: string }[];
    return rows.map((row) => (JSON.parse(row.body) as { kind: string }).kind);
  } finally {
    db.$client.close();
  }
}

describe('D20: a crash between the started fact and the words', () => {
  it.each([
    ['turn-start', false, false, []],
    ['words', false, true, ['started']],
    ['words', true, true, ['started']],
  ] as const)(
    'killed at %s (handshake %s): words handed over %s, facts on disk %o',
    async (at, handshake, handed, facts) => {
      await crash(ulid(), at, handshake);
      expect(existsSync(join(root, 'words'))).toBe(handed);
      expect(factsOnDisk()).toEqual(facts);
    },
    60_000
  );

  it('runs nothing after the restart until the home sends a fresh start', async () => {
    const runId = ulid();
    await crash(runId, 'words', true);
    const runtime = new FakeAgentRuntime('test-mode').withScenarios([
      async function* (): AsyncGenerator<StreamEvent> {
        yield { type: 'text_delta', data: { text: 'high tide at nine' } };
        yield { type: 'done', data: {} };
      },
    ]);
    runtime.getInternalSessionId.mockReturnValue(undefined);
    const home = new TestHome(createPrivateKey(pem), dorkHome);
    const { agents, agentFacts, spaceTurns, turnStartHooks } = createSpaceDouble({
      id: AGENT,
      name: 'tide-reader',
      home: agentHome,
    }).ports;
    const entry = await startComputer({
      home: 'wire',
      wire: {
        connect: home.connect,
        agentPorts: { agents, agentFacts, spaceTurns, turnStartHooks },
      },
      dorkHome,
      port: 0,
      runtimes: [runtime],
      onRefused: 'throw',
    });
    try {
      // The home hears the run started before the crash; this boot holds nothing.
      await vi.waitFor(() => expect(home.facts(runId)).toHaveLength(1), 10_000);
      expect(home.status()).toMatchObject({ held: [], chats: [], asks: [] });
      const copies = join(dorkHome, 'agent-computer', 'rules');
      expect(existsSync(copies) ? readdirSync(copies) : []).toEqual([]);
      await home.leased();
      // Time enough for any resume or resend to have reached the runtime.
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(runtime.sendMessage).not.toHaveBeenCalled();
      expect(await home.start(runId, agentHome)).toEqual({ refused: 'rules_missing' });

      await home.syncAgent();
      await home.putCopy(runId);
      expect(await home.start(runId, agentHome)).toEqual({ accepted: true });
      await vi.waitFor(
        () =>
          expect(home.facts(runId).at(-1)).toMatchObject({ kind: 'ended', ending: 'completed' }),
        10_000
      );
      expect(runtime.sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      home.close();
      await entry.stop();
    }
  }, 60_000);
});
