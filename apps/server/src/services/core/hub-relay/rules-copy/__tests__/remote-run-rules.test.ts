/**
 * @vitest-environment node
 *
 * A remote run's rules copy over step 6's builder (spec
 * `space-computer-contract` §5.2, §5.6; W15): the level is every bound that
 * holds the run, and an agent change reaches every live run of that agent as
 * a new copy at a higher version (G9). A renewal is not a change. A level the
 * home cannot read fails closed, to the strictest level.
 */
import { setSwitchReadDrafts } from '../../../turn-power/chat-outside-words.js';
import { generateKeyPairSync, sign } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import type { RelayError } from '@dorkos/shared/session-relay';
import { READ_ONLY_LEVEL, levelOfMode } from '@dorkos/shared/permission-semantics';
import type { TurnRulesTools } from '@dorkos/shared/turn-rules';
import { RulesRequestFrameSchema, readRulesCopy, type RulesCopy } from '@dorkos/shared/wire/rules';
import { SESSIONS } from '../../../../../config/constants.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { buildTurnRules } from '../../../turn-power/turn-rules/builder.js';
import { HomeRules, type RulesChannel, type UnacknowledgedPut } from '../home-rules.js';
import { RemoteRunRules, type RemoteRunInputs } from '../remote-run-rules.js';
import type { RulesCopyRun } from '../rules-signer.js';

const homeKey = generateKeyPairSync('ed25519');
const COMPUTER = 'cmp-otter';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const OTHER = '01KJXYKJYW4N8QGQ5W4GB6YA02';
const runId = (n: number) => `01KJXYKJYW4N8QGQ5W4GB6Y${String(n).padStart(3, '0')}`;
const chat = (n: number) => `0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a${String(n).padStart(2, '0')}`;

const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;
const level = (mode: string) => levelOfMode(MODES, mode)!;
const ASK = level('default');
const EDITS = level('acceptEdits');
const FULL = level('bypassPermissions');

/** The agent's level as the home reads it now, per agent; `'unreadable'` makes the read throw. */
let levels: Map<string, TurnPermissionLevel | 'unreadable'>;
/** Every rules.put the computer received, as the copy it carried. */
let puts: RulesCopy[];
/** The tools the home lists for a run now; `undefined` is no list, `'unreadable'` a failed read. */
let tools: Omit<TurnRulesTools, 'held'> | undefined | 'unreadable';
let channel: RulesChannel;
let home: HomeRules;
let kept: RemoteRunRules;
/** The home's steady clock. */
let now: number;
/** The agents the space holds paused (W19). */
let pausedAgents: Set<string>;
/** Whether the home's store of copy versions is busy. */
let storeBusy: boolean;

beforeEach(() => {
  storeBusy = false;
  now = 0;
  pausedAgents = new Set();
  levels = new Map([
    [AGENT, FULL],
    [OTHER, FULL],
  ]);
  puts = [];
  tools = undefined;
  channel = {
    computerId: COMPUTER,
    async sendControl(_features, encode, parse) {
      const frame = RulesRequestFrameSchema.parse(JSON.parse(encode('c1')!));
      const request = frame.request as { op: string; runId: string; copy?: string };
      if (request.op !== 'rules.put') return { ok: true, body: parse({ runId: request.runId }) };
      const read = readRulesCopy(new TextEncoder().encode(request.copy!));
      if (!read.ok) throw new Error(read.reason);
      puts.push(read.copy);
      return { ok: true, body: parse({ runId: request.runId, version: read.copy.version }) };
    },
  };
  const versions = new Map<string, number>();
  kept = new RemoteRunRules({
    build: (input) => buildTurnRules({ ...input, chatIds: [input.sessionId] }),
    rules: () => home,
    channel: () => channel,
    levelOf: async (_runId, inputs) => {
      const level = levels.get(inputs.agentId) ?? FULL;
      if (level === 'unreadable') throw new Error('The agent file could not be read.');
      return level;
    },
    toolsOf: async () => {
      if (tools === 'unreadable') throw new Error('The permissions could not be read.');
      return tools;
    },
    paused: (agentId) => pausedAgents.has(agentId),
  });
  home = new HomeRules(
    {
      builder: { rules: (run) => kept.signRules(run) },
      versions: {
        next: (id) => {
          if (storeBusy) throw new Error('database is locked');
          const version = (versions.get(id) ?? 0) + 1;
          versions.set(id, version);
          return version;
        },
      },
      lease: { leftMs: () => 300_000 },
      sign: (data) => sign(null, data, homeKey.privateKey),
    },
    () => now
  );
});

/** Start a live run of an agent on the computer: its inputs kept, its level read, its copy sent. */
async function startRun(n: number, agentId = AGENT, inputs: Partial<RemoteRunInputs> = {}) {
  const copy: RulesCopyRun = {
    computerId: COMPUTER,
    agentId,
    runId: runId(n),
    sessionId: chat(n),
    phase: 'turn',
  };
  kept.keep(runId(n), { computerId: COMPUTER, sessionId: chat(n), agentId, ...inputs });
  await kept.readLevel(runId(n));
  expect((await home.putRules(channel, copy)).ok).toBe(true);
}

const putsFor = (n: number) => puts.filter((copy) => copy.runId === runId(n));

describe('whether a computer holds a run’s marks', () => {
  const markedPuts = () => putsFor(1).filter((copy) => copy.rules.marks.outsider);

  it('is a no while a copy with them could not be signed, and a yes once one arrived', async () => {
    await startRun(1);
    expect(await kept.marksArrived(runId(1))).toBe(true);
    storeBusy = true;
    await expect(kept.marksRaised(runId(1), { outsider: true })).rejects.toThrow();
    await expect(kept.marksArrived(runId(1))).rejects.toThrow();
    storeBusy = false;
    expect(markedPuts()).toHaveLength(0);
    expect(await kept.marksRaised(runId(1))).toBe(true);
    expect(await kept.marksArrived(runId(1))).toBe(true);
    expect(markedPuts()).toHaveLength(1);
  });

  it('is a no, every time, when a copy with them is too large to send', async () => {
    await startRun(1);
    const teammate = Array.from({ length: 400 }, (_, n) => ({
      roomId: `room-made-up-${n}`,
      authorId: `author-made-up-${n}`,
    }));
    kept.addMarks(runId(1), { teammate });
    expect(await kept.marksArrived(runId(1))).toBe(false);
    expect(await kept.marksArrived(runId(1))).toBe(false);
    expect(putsFor(1)).toHaveLength(1);
  });

  it('is not told from a copy replaced before it was answered', async () => {
    await startRun(1);
    const open = channel;
    let refuse = () => {};
    channel = {
      computerId: COMPUTER,
      sendControl: () =>
        new Promise((resolve) => {
          const error: RelayError = { status: 409, code: 'conflict', message: 'Refused.' };
          refuse = () => resolve({ ok: false, error });
        }),
    };
    kept.addMarks(runId(1), { outsider: true });
    const first = kept.marksArrived(runId(1));
    // A status arrives: its renewal takes a higher version than the copy on its way.
    home.renewalsFor(COMPUTER);
    await home.resendUnacknowledged(channel);
    const refuseFirst = refuse;
    const second = kept.marksArrived(runId(1));
    const refuseSecond = refuse;
    expect(refuseSecond).not.toBe(refuseFirst);
    refuseFirst();
    expect(await first).toBe(false);
    refuseSecond();
    expect(await second).toBe(false);
    home.renewalsFor(COMPUTER);
    await home.resendUnacknowledged(open);
    channel = open;
    expect(await kept.marksArrived(runId(1))).toBe(true);
    expect(markedPuts()).toHaveLength(1);
  });

  it('is not told from an answer about a copy dropped since', async () => {
    await startRun(1);
    const old = putsFor(1)[0]!;
    home.views.drop(runId(1));
    home.views.note({ ...old, version: 7 });
    home.views.confirm(old);
    expect(home.views.live(runId(1))?.confirmed).toBeUndefined();
  });
});

describe('a mark raised while a run’s copy is held (W17)', () => {
  it('sends a stricter copy once, to the turn and to its background work after it', async () => {
    await startRun(1);
    expect(await kept.marksRaised(runId(1), { outsider: true })).toBe(true);
    expect(putsFor(1)[1]).toMatchObject({ phase: 'turn', rules: { marks: { outsider: true } } });
    expect(await kept.marksRaised(runId(1), { outsider: true })).toBe(false);

    await startRun(2);
    await home.endTurn(channel, home.views.live(runId(2))!.run, { backgroundWorkIds: ['bash-1'] });
    expect(await kept.marksRaised(runId(2), { outsider: true })).toBe(true);
    expect(putsFor(2).at(-1)).toMatchObject({
      phase: 'background',
      backgroundWorkIds: ['bash-1'],
      rules: { marks: { outsider: true } },
    });
  });

  it('sends nothing for a run with no copy here', async () => {
    expect(await kept.marksRaised(runId(3), { outsider: true })).toBe(false);
    expect(puts).toEqual([]);
  });
});

describe('a remote run’s rules', () => {
  it('carry the start’s own bound and the agent’s level, both holding', async () => {
    await startRun(1, AGENT, { permissionCeiling: EDITS });
    expect(putsFor(1)[0]?.rules.level).toEqual([EDITS, FULL]);
    expect(putsFor(1)[0]?.rules.tier).toBe('owner');
  });

  it('carry the list of tools the home computed, and none when it could not (C23b part 3, C)', async () => {
    // Red when: the copy drops the list, or a failed read passes for a list that hides nothing.
    tools = {
      built: true,
      hidden: ['relay_send'],
      blockedAreas: ['relay'],
      blockedNote: 'Blocked.',
    };
    await startRun(1);
    expect(putsFor(1)[0]?.rules.tools).toEqual({ ...tools, held: [] });

    tools = 'unreadable';
    await startRun(2);
    expect(putsFor(2)[0]?.rules.tools.built).toBe(false);
  });

  it('hold a copy signed before any level read to the strictest level', async () => {
    kept.keep(runId(1), { computerId: COMPUTER, sessionId: chat(1), agentId: AGENT });
    const run = { computerId: COMPUTER, agentId: AGENT, runId: runId(1), sessionId: chat(1) };
    expect((await home.putRules(channel, { ...run, phase: 'turn' })).ok).toBe(true);
    expect(putsFor(1)[0]?.rules.level).toEqual(READ_ONLY_LEVEL);
  });

  it('fail closed when the level read fails: the strictest level, which a later read never loosens', async () => {
    levels.set(AGENT, 'unreadable');
    await startRun(1);
    expect(putsFor(1)[0]?.rules.level).toEqual(READ_ONLY_LEVEL);

    levels.set(AGENT, FULL);
    expect(await kept.agentChanged(AGENT)).toEqual([]);
    expect(kept.rulesOf(putsFor(1)[0]!)?.level).toEqual(READ_ONLY_LEVEL);
  });
});

describe('G9: two live turns of one agent, then a lowered level', () => {
  it('pushes a lowered level as a stricter change: unacknowledged, the run is stopped (W16)', async () => {
    await startRun(1);
    const told: UnacknowledgedPut[] = [];
    home.onUnacknowledged((put) => told.push(put));
    const refused: RelayError = { status: 409, code: 'conflict', message: 'Refused.' };
    channel = { computerId: COMPUTER, sendControl: async () => ({ ok: false, error: refused }) };
    levels.set(AGENT, ASK);
    expect(await kept.agentChanged(AGENT)).toEqual([]);
    expect(told).toEqual([expect.objectContaining({ runId: runId(1), stricter: true })]);
  });

  it('sends both runs a new copy with the new level at a higher version', async () => {
    await startRun(1);
    await startRun(2);
    await startRun(3, OTHER);
    const first = [putsFor(1)[0]!, putsFor(2)[0]!];
    expect(first.map((copy) => copy.rules.level)).toEqual([FULL, FULL]);

    levels.set(AGENT, ASK);
    expect((await kept.agentChanged(AGENT)).sort()).toEqual([runId(1), runId(2)]);

    for (const [i, n] of [1, 2].entries()) {
      const pushed = putsFor(n)[1]!;
      expect(pushed.rules.level).toEqual(ASK);
      expect(pushed.version).toBeGreaterThan(first[i]!.version);
    }
    // Another agent's live run is not touched.
    expect(putsFor(3)).toHaveLength(1);
  });

  it('sends nothing when the level did not change, and never raises a live run', async () => {
    await startRun(1);
    levels.set(AGENT, ASK);
    await kept.agentChanged(AGENT);
    expect(putsFor(1)).toHaveLength(2);

    // The same level again, and then a raised one: no new copy, the run stays at Ask.
    expect(await kept.agentChanged(AGENT)).toEqual([]);
    levels.set(AGENT, FULL);
    expect(await kept.agentChanged(AGENT)).toEqual([]);
    expect(putsFor(1)).toHaveLength(2);
    expect(kept.rulesOf(putsFor(1)[1]!)?.level).toEqual(ASK);
    // Nor does the next renewal carry the raised level: it reaches the agent's next turn only.
    const renewed = readRulesCopy(new TextEncoder().encode(home.renewalsFor(COMPUTER)[0]!.copy));
    if (!renewed.ok) throw new Error(renewed.reason);
    expect(renewed.copy.rules.level).toEqual(ASK);
  });

  it('a plain renewal sends no copy of its own and keeps the level as it was', async () => {
    await startRun(1);
    const renewals = home.renewalsFor(COMPUTER);
    expect(renewals).toHaveLength(1);
    // Renewals ride the status answer; nothing was put on the channel for them.
    expect(putsFor(1)).toHaveLength(1);
    const renewed = readRulesCopy(new TextEncoder().encode(renewals[0]!.copy));
    if (!renewed.ok) throw new Error(renewed.reason);
    expect(renewed.copy.rules.level).toEqual(FULL);
    expect(renewed.copy.version).toBeGreaterThan(putsFor(1)[0]!.version);
  });
});

describe('a run whose marks the home cannot read', () => {
  it('gets no copy signed', async () => {
    await startRun(1);
    expect(home.renewalsFor(COMPUTER)).toHaveLength(1);
    setSwitchReadDrafts(() => {
      throw new Error('disk I/O error');
    });
    try {
      expect(home.renewalsFor(COMPUTER)).toEqual([]);
    } finally {
      setSwitchReadDrafts(undefined);
    }
  });
});

describe('a pause on the copy (W19)', () => {
  it('rides each live run’s copy as paused, pushed as a stricter change', async () => {
    await startRun(1);
    await startRun(2, OTHER);
    expect(putsFor(1)[0]?.rules.paused).toBeUndefined();
    pausedAgents.add(AGENT);
    expect(await kept.pauseChanged(AGENT, true)).toEqual([runId(1)]);
    expect(putsFor(1).at(-1)?.rules.paused).toBe(true);
    expect(putsFor(2)).toHaveLength(1);
    const told: UnacknowledgedPut[] = [];
    home.onUnacknowledged((put) => told.push(put));
    const refused: RelayError = { status: 409, code: 'conflict', message: 'Refused.' };
    channel = { computerId: COMPUTER, sendControl: async () => ({ ok: false, error: refused }) };
    pausedAgents.delete(AGENT);
    expect(await kept.pauseChanged(AGENT, false)).toEqual([]);
    expect(told).toEqual([expect.objectContaining({ runId: runId(1), stricter: false })]);
  });

  it('is gone from the copy a resume pushes', async () => {
    pausedAgents.add(AGENT);
    await startRun(1);
    expect(putsFor(1)[0]?.rules.paused).toBe(true);
    pausedAgents.delete(AGENT);
    expect(await kept.pauseChanged(AGENT, false)).toEqual([runId(1)]);
    expect(putsFor(1).at(-1)?.rules.paused).toBeUndefined();
  });
});

describe('G9 on a background copy', () => {
  const CEILING = SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS;

  it('re-puts it with the time left, never past the deadline, and not at all once it passed', async () => {
    await startRun(1);
    const turn = home.views.live(runId(1))!.run;
    await home.endTurn(channel, turn, { backgroundWorkIds: ['task-1'], endedAt: 0 });
    expect(putsFor(1).at(-1)).toMatchObject({ phase: 'background', deadlineMs: CEILING });

    // A status every 4 minutes kept it renewed until two minutes before the deadline.
    for (now = 240_000; now < CEILING - 120_000; now += 240_000) home.renewalsFor(COMPUTER);
    now = CEILING - 120_000;
    expect(home.renewalsFor(COMPUTER)).toHaveLength(1);
    now = CEILING - 60_000;
    levels.set(AGENT, ASK);
    expect(await kept.agentChanged(AGENT)).toEqual([runId(1)]);
    expect(putsFor(1).at(-1)).toMatchObject({
      phase: 'background',
      deadlineMs: 60_000,
      lifeMs: 60_000,
      rules: { level: ASK },
    });

    // Past the deadline a lowered level is not re-signed: the copy ends with its life.
    now = CEILING + 1;
    const sent = puts.length;
    levels.set(AGENT, READ_ONLY_LEVEL);
    expect(await kept.agentChanged(AGENT)).toEqual([]);
    expect(puts).toHaveLength(sent);
    expect(home.views.live(runId(1))).toBeNull();
  });
});

describe('the end of a run', () => {
  it('forgets an ended run and drops its copy, so it is never renewed', async () => {
    await startRun(1);
    await startRun(2);
    kept.prune((id) => id === runId(2));
    await Promise.resolve();
    expect(home.views.live(runId(1))).toBeNull();
    expect(home.renewalsFor(COMPUTER).map((renewal) => renewal.runId)).toEqual([runId(2)]);
    expect(kept.rulesOf({ ...putsFor(1)[0]! })).toBeNull();
  });
});
