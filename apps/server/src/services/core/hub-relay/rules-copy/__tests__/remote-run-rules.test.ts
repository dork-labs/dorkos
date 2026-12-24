/**
 * @vitest-environment node
 *
 * A remote run's rules copy over step 6's builder (spec
 * `space-computer-contract` §5.2, §5.6; W15): the level is every bound that
 * holds the run, and an agent change reaches every live run of that agent as
 * a new copy at a higher version (G9). A renewal is not a change. A level the
 * home cannot read fails closed, to the strictest level.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { READ_ONLY_LEVEL, levelOfMode } from '@dorkos/shared/permission-semantics';
import { RulesRequestFrameSchema, readRulesCopy, type RulesCopy } from '@dorkos/shared/wire/rules';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { buildTurnRules } from '../../../turn-power/turn-rules/builder.js';
import { HomeRules, type RulesChannel } from '../home-rules.js';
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
let levels: Map<string, TurnPermissionLevel | null | 'unreadable'>;
/** Every rules.put the computer received, as the copy it carried. */
let puts: RulesCopy[];
let channel: RulesChannel;
let home: HomeRules;
let kept: RemoteRunRules;

beforeEach(() => {
  levels = new Map([
    [AGENT, FULL],
    [OTHER, FULL],
  ]);
  puts = [];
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
    build: (input) => buildTurnRules(input),
    rules: () => home,
    channel: () => channel,
    levelOf: async (_runId, inputs) => {
      const level = levels.get(inputs.agentId) ?? null;
      if (level === 'unreadable') throw new Error('The agent file could not be read.');
      return level;
    },
  });
  home = new HomeRules(
    {
      builder: { rules: (run) => kept.rulesOf(run) },
      versions: {
        next: (id) => {
          const version = (versions.get(id) ?? 0) + 1;
          versions.set(id, version);
          return version;
        },
      },
      sign: (data) => sign(null, data, homeKey.privateKey),
    },
    () => 0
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

describe('a remote run’s rules', () => {
  it('carry the start’s own bound and the agent’s level, both holding', async () => {
    await startRun(1, AGENT, { permissionCeiling: EDITS });
    expect(putsFor(1)[0]?.rules.level).toEqual([EDITS, FULL]);
    expect(putsFor(1)[0]?.rules.tier).toBe('owner');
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
