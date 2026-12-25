/**
 * @vitest-environment node
 *
 * Where an agent computer's runner leases meet its channel (spec
 * `space-computer-contract` §9, step W18; Security's C14, C15): a status names
 * the leases held and its answer renews them, counted from that status's
 * send, only under `runner.lease`; the composed entry refuses a `turn.start`
 * with no lease as `not_this_computer`, before any taker sees it; the lapse
 * drops the agent's copies and ends its chats; and only the status answer's
 * path grants a lease.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { ComputerStatusCall } from '@dorkos/shared/wire/status';
import { HubFeatureLink } from '../../wire-clients/hub-features.js';
import { computerReport } from '../../wire-clients/computer-report.js';
import { serveFromStore } from '../../dialer/relay-served.js';
import { turnStartOf } from '../../../hub-relay/__tests__/wire-turns-parts.js';
import { AGENT } from '../../rules-copy/__tests__/rules-fixture.js';
import { leaseClock } from '../lease-clock.js';
import { RunnerLeases } from '../runner-leases.js';
import { endChatsUnder } from '../end-chats.js';
import type { AgentSyncServer } from '../../agent-sync/agent-sync-server.js';
import type { ComputerRules } from '../../rules-copy/computer-rules.js';
import {
  computerRunnerLeases,
  createSessionRelayDialer,
  wireSessionRelay,
  type SessionRelayWiring,
} from '../../index.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const LIFE = 300_000;
const STATUS = ['computer.status', 'computer.status.runs'];

/** Leases on a clock the test moves. */
function leasesAt() {
  const t = { boot: 10_000 };
  const leases = new RunnerLeases({
    clock: leaseClock({ boot: () => t.boot, steady: () => 0, wall: () => 0 }, false),
    schedule: () => () => undefined,
  });
  return { t, leases };
}

/** A link whose home agreed `home`, reporting, with these leases. */
function linkWith(home: readonly string[], leases: RunnerLeases, sent: string[]) {
  const link = new HubFeatureLink(
    [...SESSION_RELAY_FEATURES, ...STATUS, 'runner.lease'],
    'agent-computer',
    {
      send: (text: string) => sent.push(text) > 0,
      report: computerReport({ bootId: () => RUN, runtimeTypes: () => [] }),
      leases,
    }
  );
  link.read(JSON.stringify({ type: 'features', features: home }));
  return link;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The calls a link sent, parsed. */
const callsIn = (sent: string[]) =>
  sent.map((text) => JSON.parse(text) as { id: string; call: ComputerStatusCall });

describe('the runner lease on the channel', () => {
  it('names the leases held in each status, and renews them from that status’s send', async () => {
    const { t, leases } = leasesAt();
    const sent: string[] = [];
    const link = linkWith([...STATUS, 'runner.lease'], leases, sent);
    await settle();
    const [first] = callsIn(sent);
    expect(first!.call.leases).toEqual({ held: [], more: false });
    // The answer comes two seconds after the status left.
    t.boot += 2_000;
    const body = { ok: true, leases: [{ agentId: AGENT, lifeMs: LIFE }] };
    link.read(JSON.stringify({ type: 'call.result', id: first!.id, ok: true, body }));
    await settle();
    t.boot += LIFE - 2_001;
    expect(leases.holds(AGENT)).toBe(true);
    t.boot += 1;
    expect(leases.holds(AGENT)).toBe(false);
  });

  it('reports at once after a first grant, so the home hears of it', async () => {
    const { leases } = leasesAt();
    const sent: string[] = [];
    const link = linkWith([...STATUS, 'runner.lease'], leases, sent);
    await settle();
    const body = { ok: true, leases: [{ agentId: AGENT, lifeMs: LIFE }] };
    link.read(JSON.stringify({ type: 'call.result', id: callsIn(sent)[0]!.id, ok: true, body }));
    await settle();
    expect(callsIn(sent)).toHaveLength(2);
    expect(callsIn(sent)[1]!.call.leases).toEqual({ held: [AGENT], more: false });
  });

  it('takes no lease, and names none, without runner.lease agreed', async () => {
    const { leases } = leasesAt();
    const sent: string[] = [];
    const link = linkWith(STATUS, leases, sent);
    await settle();
    const [first] = callsIn(sent);
    expect(first!.call.leases).toBeUndefined();
    const body = { ok: true, leases: [{ agentId: AGENT, lifeMs: LIFE }] };
    link.read(JSON.stringify({ type: 'call.result', id: first!.id, ok: true, body }));
    await settle();
    expect(leases.holds(AGENT)).toBe(false);
  });
});

describe('the composed entry', () => {
  let home: string;
  // A throwaway data folder: the composed rules copies clear theirs at first use.
  beforeAll(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'lease-entry-'));
    vi.stubEnv('DORK_HOME', home);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('refuses a start with no lease as not_this_computer, before any taker sees it (C14)', () => {
    const leases = computerRunnerLeases();
    const taken: unknown[] = [];
    const out: RelayComputerFrame[] = [];
    const turns = { features: () => [], handle: (frame: unknown) => taken.push(frame) };
    const frame = { type: 'request' as const, id: 'r1', request: turnStartOf(RUN) };
    serveFromStore({ kind: 'turn', frame }, { leases, turns }, (f) => out.push(f));
    expect(out).toEqual([
      { type: 'result', id: 'r1', ok: true, body: { refused: 'not_this_computer' } },
    ]);
    expect(taken).toEqual([]);
    leases.apply([{ agentId: AGENT, lifeMs: LIFE }], leases.now());
    serveFromStore({ kind: 'turn', frame }, { leases, turns }, (f) => out.push(f));
    expect(taken).toEqual([frame]);
    leases.clear();
  });

  it('ends the agent’s chats under its own folder when its lease ends (C14)', async () => {
    const ended: string[] = [];
    wireSessionRelay({
      endChatsUnder: async (folder: string) => {
        ended.push(folder);
      },
    } as unknown as SessionRelayWiring);
    const leases = computerRunnerLeases();
    leases.apply([{ agentId: AGENT, lifeMs: LIFE }], leases.now());
    leases.release(AGENT);
    expect(ended).toHaveLength(1);
    expect(ended[0]!.endsWith(path.join('agent-computer', 'agents', AGENT))).toBe(true);
  });
});

describe('the composed entry’s copies and pin', () => {
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'lease-copies-'));
    vi.stubEnv('DORK_HOME', home);
  });
  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  /** The stores the production dialer was composed with. */
  function composed() {
    const dialer = createSessionRelayDialer(() => {
      throw new Error('this test never dials');
    });
    return (
      dialer as unknown as {
        deps: { rules: ComputerRules; agents: AgentSyncServer; readPin: () => unknown };
      }
    ).deps;
  }

  it('drops the agent’s copies in the tick its lease ends (C14)', () => {
    const { rules } = composed();
    const drop = vi.spyOn(rules, 'dropAgent');
    const leases = computerRunnerLeases();
    leases.apply([{ agentId: AGENT, lifeMs: LIFE }], leases.now());
    leases.release(AGENT);
    expect(drop.mock.calls).toEqual([[AGENT]]);
  });

  it('gives the lease up on a remove only when it holds no copy of the agent', async () => {
    const { rules, agents } = composed();
    const leases = computerRunnerLeases();
    const remove = { op: 'agents.sync' as const, agentId: AGENT, remove: true as const };
    const holds = vi.spyOn(rules, 'holdsCopyOf').mockReturnValue(true);
    leases.apply([{ agentId: AGENT, lifeMs: LIFE }], leases.now());
    expect(await agents.apply(remove, false, true)).toEqual({
      ok: true,
      body: { agentId: AGENT, released: false },
    });
    expect(leases.holds(AGENT)).toBe(true);
    holds.mockReturnValue(false);
    expect(await agents.apply(remove, false, true)).toEqual({
      ok: true,
      body: { agentId: AGENT, released: true },
    });
    expect(leases.holds(AGENT)).toBe(false);
  });

  it('ends every lease when it reads no pin to dial (C12)', () => {
    const leases = computerRunnerLeases();
    leases.apply([{ agentId: AGENT, lifeMs: LIFE }], leases.now());
    expect(composed().readPin()).toBeNull();
    expect(leases.holds(AGENT)).toBe(false);
  });
});

describe('endChatsUnder', () => {
  it('ends only the chats under the folder, on every runtime, and never throws', async () => {
    const root = path.resolve('/data/agent-computer/agents', AGENT);
    const picked: string[] = [];
    const runtime = {
      endSessionsWhere: async (belongs: (s: { sessionId: string; cwd?: string }) => boolean) => {
        const chats = [
          { sessionId: 'in', cwd: path.join(root, 'home') },
          { sessionId: 'root', cwd: root },
          { sessionId: 'beside', cwd: `${root}-other` },
          { sessionId: 'none', cwd: undefined },
        ];
        const hit = chats.filter((chat) => belongs(chat)).map((chat) => chat.sessionId);
        picked.push(...hit);
        return hit;
      },
    };
    const broken = { endSessionsWhere: async () => Promise.reject(new Error('gone')) };
    expect(await endChatsUnder([runtime, broken] as never, root)).toEqual(['in', 'root']);
    expect(picked).toEqual(['in', 'root']);
  });
});

describe('who grants a lease (C15)', () => {
  const SRC = fileURLToPath(new URL('../../../../../', import.meta.url));

  /** Every non-test source file under `apps/server/src`, relative to it. */
  function sources(dir = SRC): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === '__tests__' || name === 'node_modules') continue;
        out.push(...sources(full));
      } else if (/\.ts$/.test(name) && !/\.(test|spec)\.ts$/.test(name)) {
        out.push(path.relative(SRC, full).split(path.sep).join('/'));
      }
    }
    return out;
  }

  it('is only the status answer’s path', () => {
    const granting = sources().filter((file) =>
      /\bleases\??\.apply\(/.test(readFileSync(path.join(SRC, file), 'utf8'))
    );
    expect(granting).toEqual(['services/core/session-relay/wire-clients/hub-features.ts']);
  });

  it('keeps the holder to the shared package and its own folder', () => {
    const folder = path.join(SRC, 'services/core/session-relay/runner-lease');
    for (const name of ['runner-leases.ts', 'lease-clock.ts', 'end-chats.ts']) {
      const text = readFileSync(path.join(folder, name), 'utf8');
      const specifiers = [...text.matchAll(/from '([^']+)'/g)].map((match) => match[1]!);
      expect(
        specifiers.filter(
          (spec) =>
            !spec.startsWith('@dorkos/shared/') &&
            !spec.startsWith('./') &&
            !spec.startsWith('node:')
        )
      ).toEqual([]);
    }
  });
});
