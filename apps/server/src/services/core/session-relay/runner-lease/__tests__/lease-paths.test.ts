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
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { composeRunnerLeases } from '../compose-leases.js';
import { chatEnder, endChatsUnder } from '../end-chats.js';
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

/** Grant the composed leases AGENT. Waited for: a grant in the same tick of a coarse clock as a remove is not taken. */
const grant = (leases: RunnerLeases, lifeMs = LIFE) =>
  vi.waitFor(() => expect(leases.apply([{ agentId: AGENT, lifeMs }], leases.now())).toBe(true));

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

describe('work stopped at a lease’s end', () => {
  const answer = (link: HubFeatureLink, id: string, ok: boolean) =>
    link.read(
      JSON.stringify(
        ok
          ? { type: 'call.result', id, ok, body: { ok: true } }
          : { type: 'call.result', id, ok, error: { status: 503, code: 'busy', message: 'Busy.' } }
      )
    );

  it('is in the next status with its reason, until the home takes one', async () => {
    const { leases } = leasesAt();
    leases.stopped.counter('lapsed')(2);
    leases.stopped.counter('slept')(1);
    leases.stopped.counter('slept')(0);
    const sent: string[] = [];
    const link = linkWith([...STATUS, 'runner.lease'], leases, sent);
    await settle();
    const [first] = callsIn(sent);
    expect(first!.call.leases?.ended).toEqual([
      { why: 'lapsed', chats: 2, since: expect.any(String) },
      { why: 'slept', chats: 1, since: expect.any(String) },
    ]);
    // One more stops before the answer: only that one is left to tell.
    leases.stopped.counter('lapsed')(1);
    answer(link, first!.id, true);
    await settle();
    expect(leases.held().ended).toEqual([{ why: 'lapsed', chats: 1, since: expect.any(String) }]);
  });

  it('stays to be told when the home refuses the status', async () => {
    const { leases } = leasesAt();
    leases.stopped.counter('lapsed')(1);
    const sent: string[] = [];
    const link = linkWith([...STATUS, 'runner.lease'], leases, sent);
    await settle();
    answer(link, callsIn(sent)[0]!.id, false);
    await settle();
    expect(leases.held().ended).toHaveLength(1);
  });

  it('is never told to another home, work stopped late included', () => {
    const { leases } = leasesAt();
    leases.homeIs('one');
    const late = leases.stopped.counter('lapsed');
    leases.stopped.counter('slept')(1);
    leases.homeIs('two');
    late(1);
    expect(leases.held().ended).toBeUndefined();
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
        return true;
      },
    } as unknown as SessionRelayWiring);
    const leases = computerRunnerLeases();
    leases.apply([{ agentId: AGENT, lifeMs: LIFE }], leases.now());
    leases.release(AGENT);
    expect(ended).toHaveLength(1);
    expect(ended[0]!.endsWith(path.join('agent-computer', 'agents', AGENT))).toBe(true);
  });
});

describe('the composed entry’s reason', () => {
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'lease-reason-'));
    vi.stubEnv('DORK_HOME', home);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('is told for a lapse that stopped a chat, and not for a remove or a changed pin', async () => {
    wireSessionRelay({
      endChatsUnder: async (_folder: string, stopped: (chats: number) => void) => {
        stopped(1);
        return true;
      },
    } as unknown as SessionRelayWiring);
    const leases = computerRunnerLeases();
    await grant(leases);
    leases.clear();
    await settle();
    expect(leases.held().ended).toBeUndefined();
    await grant(leases, 50);
    const one = [{ why: 'lapsed', chats: 1, since: expect.any(String) }];
    await vi.waitFor(() => expect(leases.held().ended).toEqual(one));
    await grant(leases);
    leases.release(AGENT);
    await settle();
    expect(leases.held().ended).toEqual(one);
    leases.clear();
  });
});

describe('the composed leases, on a boot-time clock that cannot be read (C3)', () => {
  it('end the agent’s chat, and the home is told why', async () => {
    const t: { boot: number | null } = { boot: 10_000 };
    const ended: string[] = [];
    const leases = composeRunnerLeases(
      {
        agents: () => ({ agentRootOf: () => '/data/prober', useLeases: () => undefined }),
        rules: () => ({ dropAgent: () => undefined, holdsCopyOf: () => false }),
        endChatsUnder: async (folder, stopped) => {
          ended.push(folder);
          stopped(1);
          return true;
        },
      },
      {
        clock: leaseClock({ boot: () => t.boot, steady: () => 0, wall: () => 0 }, false),
        schedule: () => () => undefined,
      }
    );
    leases.apply([{ agentId: AGENT, lifeMs: LIFE }], leases.now());
    t.boot = null;
    expect(leases.holds(AGENT)).toBe(false);
    await settle();
    expect(ended).toEqual(['/data/prober']);
    expect(leases.stopped.untold()).toEqual([
      { why: 'clock-unreadable', chats: 1, since: expect.any(String) },
    ]);
  });
});

describe('the composed entry’s copies and pin', () => {
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'lease-copies-'));
    vi.stubEnv('DORK_HOME', home);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(() => {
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

  it('drops the agent’s copies in the tick its lease ends (C14)', async () => {
    const { rules } = composed();
    const drop = vi.spyOn(rules, 'dropAgent');
    const leases = computerRunnerLeases();
    await grant(leases);
    leases.release(AGENT);
    expect(drop.mock.calls).toEqual([[AGENT]]);
  });

  it('gives the lease up on a remove only when it holds no copy of the agent', async () => {
    const { rules, agents } = composed();
    const leases = computerRunnerLeases();
    const remove = { op: 'agents.sync' as const, agentId: AGENT, remove: true as const };
    const holds = vi.spyOn(rules, 'holdsCopyOf').mockReturnValue(true);
    await grant(leases);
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

  it('says it gave the agent up only once the agent’s chats here have ended', async () => {
    const { agents } = composed();
    let ended!: (clear: boolean) => void;
    wireSessionRelay({
      endChatsUnder: () => new Promise<boolean>((resolve) => (ended = resolve)),
    } as unknown as SessionRelayWiring);
    const remove = { op: 'agents.sync' as const, agentId: AGENT, remove: true as const };
    for (const clear of [false, true]) {
      let answered = false;
      const answer = agents.apply(remove, false, true).finally(() => (answered = true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(answered).toBe(false);
      ended(clear);
      expect(await answer).toEqual({ ok: true, body: { agentId: AGENT, released: clear } });
    }
  });

  it('ends every lease when it reads no pin to dial (C12)', async () => {
    const leases = computerRunnerLeases();
    await grant(leases);
    expect(composed().readPin()).toBeNull();
    expect(leases.holds(AGENT)).toBe(false);
  });
});

describe('endChatsUnder', () => {
  const root = path.resolve('/data/agent-computer/agents', AGENT);
  type Chat = { sessionId: string; cwd?: string };

  /** A runtime with these chats live; `stuck` ones survive being ended. */
  function runtimeWith(chats: Chat[], stuck: string[] = []) {
    const live = new Map(chats.map((chat) => [chat.sessionId, chat]));
    return {
      live,
      endSessionsWhere: async (belongs: (chat: Chat) => boolean) => {
        const hit = [...live.values()].filter((chat) => belongs(chat));
        const ended = hit.map((chat) => chat.sessionId).filter((id) => !stuck.includes(id));
        for (const id of ended) live.delete(id);
        return ended;
      },
    };
  }

  it('ends only the chats under the folder, on every runtime, and says none is left', async () => {
    const one = runtimeWith([
      { sessionId: 'in', cwd: path.join(root, 'home') },
      { sessionId: 'beside', cwd: `${root}-other` },
    ]);
    const two = runtimeWith([{ sessionId: 'root', cwd: root }]);
    expect(await endChatsUnder([one, two] as never, root)).toBe(true);
    expect([[...one.live.keys()], [...two.live.keys()]]).toEqual([['beside'], []]);
    const again = vi.fn();
    await endChatsUnder([runtimeWith([{ sessionId: 'root', cwd: root }])] as never, root, again);
    expect(again.mock.calls).toEqual([[1]]);
  });

  it('says one may be left when a chat did not end, has no known folder, or a runtime failed', async () => {
    const stuck = runtimeWith([{ sessionId: 'in', cwd: root }], ['in']);
    const unknown = runtimeWith([{ sessionId: 'nowhere' }]);
    const broken = { endSessionsWhere: async () => Promise.reject(new Error('gone')) };
    for (const runtime of [stuck, unknown, broken]) {
      expect(await endChatsUnder([runtime] as never, root)).toBe(false);
    }
    expect(unknown.live.size).toBe(1);
  });

  it('ends a chat kept by its real path when the data folder is a link, deleted folder or not', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'lease-link-')));
    mkdirSync(path.join(base, 'real'));
    symlinkSync(path.join(base, 'real'), path.join(base, 'data'));
    const runtime = runtimeWith([
      { sessionId: 'in', cwd: path.join(base, 'real', AGENT, 'gone') },
      { sessionId: 'beside', cwd: path.join(base, 'real', 'other') },
    ]);
    const clear = await endChatsUnder([runtime] as never, path.join(base, 'data', AGENT));
    rmSync(base, { recursive: true, force: true });
    expect({ clear, live: [...runtime.live.keys()] }).toEqual({ clear: true, live: ['beside'] });
  });

  it('answers in bounded time, and joins an ending already under way', async () => {
    const end = vi.fn(() => new Promise<boolean>(() => undefined));
    const ending = chatEnder(end, 10);
    expect(await Promise.all([ending(AGENT, 'lapsed'), ending(AGENT, 'lapsed')])).toEqual([
      false,
      false,
    ]);
    expect(end).toHaveBeenCalledTimes(1);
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

  // It reads every source file, which takes a while on a busy computer.
  it('is only the status answer’s path', () => {
    const granting = sources().filter((file) =>
      /\bleases\??\.apply\(/.test(readFileSync(path.join(SRC, file), 'utf8'))
    );
    expect(granting).toEqual(['services/core/session-relay/wire-clients/hub-features.ts']);
  }, 30_000);

  it('keeps the holder to the shared package and its own folder', () => {
    const folder = path.join(SRC, 'services/core/session-relay/runner-lease');
    const names = ['runner-leases.ts', 'lease-clock.ts', 'lease-ends.ts', 'end-chats.ts'];
    for (const name of [...names, 'real-dir.ts']) {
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
