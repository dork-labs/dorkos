/**
 * @vitest-environment node
 *
 * O7's level claim (spec `space-computer-contract` §5.2, §5.5; W15): a remote
 * run's level is read from the agent's home on this home, through the modes
 * of the agent's own runtime as this home registers it, never the forwarding
 * runtime the chat is bound to (which declares no modes). The agent's synced
 * copy on the computer is never read for it, so a copy there that claims a
 * higher level changes nothing. The cwd half of O7 is `start-remote.test.ts`
 * ("paths on the computer"). A level the home cannot read fails closed, to
 * the strictest level.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type {
  PermissionStop,
  RuntimeCapabilities,
  TurnPermissionCeiling,
} from '@dorkos/shared/agent-runtime';
import { READ_ONLY_LEVEL, levelOfMode, resolveStopMode } from '@dorkos/shared/permission-semantics';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { RulesRequestFrameSchema, readRulesCopy, type RulesCopy } from '@dorkos/shared/wire/rules';
import { remoteCapabilities } from '../../../services/core/hub-relay/forwarding-runtime/remote-answers.js';
import {
  HomeRules,
  type RulesChannel,
} from '../../../services/core/hub-relay/rules-copy/home-rules.js';
import { RemoteRunRules } from '../../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { ranUnder } from '../../../services/core/turn-power/__tests__/teammate-turn.fixture.js';
import { setChatRiseFacts } from '../../../services/core/turn-power/chat-rise-facts.js';
import { setChatTurnRecordDb } from '../../../services/core/turn-power/chat-row/chat-turn-record.js';
import { buildTurnRules } from '../../../services/core/turn-power/turn-rules/builder.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { boundAtHome, remoteRunInputsOf } from '../remote-run-inputs.js';
import { agentRuntimeOf, homeLevelOf, type HomeLevelSources } from '../remote-level.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const COMPUTER = 'cmp-otter';
const FORWARDING = 'remote:01KJXYKJYW4N8QGQ5W4GB6YH01:claude-code';
/** The agent's home on this home, which Mesh names. */
const HOME = '/home/agents/agent-1';
/** Its synced copy on the computer, as the computer's `agents.sync` answer named it. */
const ON_COMPUTER = '/computer/agents/agent-1';
const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;
/** A stop's level on the agent's own runtime. */
const stopLevel = (stop: PermissionStop) =>
  levelOfMode(MODES, resolveStopMode(stop, MODES.values)!);

/** This home's registry: the agent's own runtime, and the chat's forwarding runtime as the home builds it. */
const REGISTRY: Record<string, RuntimeCapabilities> = {
  'claude-code': CLAUDE_CODE_CAPABILITIES,
  [FORWARDING]: remoteCapabilities(FORWARDING, null),
};

/** Each folder's agent stop: the home's says Ask; the computer's copy claims Full. */
const STOPS: Record<string, PermissionStop> = { [HOME]: 'ask', [ON_COMPUTER]: 'autonomy' };

/** A level reader as the server's: the folder's stop, put through the runtime's declared modes. */
function readStops(stops: Record<string, PermissionStop | null>, read: string[] = []) {
  return async ({
    agentPath,
    capabilities,
  }: {
    agentPath: string;
    capabilities: RuntimeCapabilities | undefined;
  }) => {
    read.push(agentPath);
    const stop = stops[agentPath] ?? null;
    return { stop, mode: resolveStopMode(stop, capabilities?.permissionModes.values) };
  };
}

/** The sources, reading each folder's stop and recording which folders were read. */
function sources(over: Partial<HomeLevelSources> = {}) {
  const read: string[] = [];
  const all: HomeLevelSources = {
    agentPath: (agentId) => (agentId === AGENT ? HOME : undefined),
    // The chat binding's runtime type: the agent's own runtime, not the forwarding one.
    runtimeOf: (sessionId) => (sessionId === CHAT ? 'claude-code' : null),
    chatMode: () => null,
    capabilitiesOf: (type) => REGISTRY[type],
    readLevel: readStops(STOPS, read),
    ...over,
  };
  return { all, read };
}

const run = { agentId: AGENT, sessionId: CHAT };

/** Whether a person set the chat's mode by hand, which keeps it from following its agent up. */
let byPerson = false;
beforeEach(() => {
  byPerson = false;
  setChatRiseFacts({
    mayRise: () => !byPerson,
    personSet: () => byPerson,
    notePersonSetMode: () => {},
  });
});
afterEach(() => setChatRiseFacts(null));

describe('O7: a synced copy that claims a higher level changes nothing', () => {
  it('reads the level at the agent’s home on this home, never the computer’s copy', async () => {
    const { all, read } = sources();
    expect(await homeLevelOf(all, run)).toEqual(stopLevel('ask'));
    expect(read).toEqual([HOME]);
  });

  it('bounds a configured Ask stop through the agent’s own runtime, never no bound', async () => {
    const level = await homeLevelOf(sources().all, run);
    expect(level).not.toBeNull();
    expect(level).toEqual(stopLevel('ask'));
    // Read through the forwarding runtime, whose modes are none, it holds to read only.
    expect(REGISTRY[FORWARDING]!.permissionModes.values).toEqual([]);
    expect(await homeLevelOf(sources({ runtimeOf: () => FORWARDING }).all, run)).toEqual(
      READ_ONLY_LEVEL
    );
    const unprefixed = sources({ capabilitiesOf: () => remoteCapabilities('claude-code', null) });
    expect(await homeLevelOf(unprefixed.all, run)).toEqual(READ_ONLY_LEVEL);
  });

  it('fails closed to the strictest level, never the runtime’s default, when the level cannot be read', async () => {
    const cases: Partial<HomeLevelSources>[] = [
      { agentPath: () => undefined },
      { runtimeOf: () => null },
      { capabilitiesOf: () => undefined },
      {
        readLevel: async () => {
          throw new Error('unreadable');
        },
      },
      { readLevel: async () => ({ stop: 'ask', mode: 'no-such-mode' }) },
      // A stop set, and no mode for it.
      { readLevel: async () => ({ stop: 'ask', mode: undefined }) },
    ];
    for (const over of cases) {
      expect(await homeLevelOf(sources(over).all, run)).toEqual(READ_ONLY_LEVEL);
    }
  });

  it('holds to read only when nothing is set but the runtime is a forwarding one or declares no modes', async () => {
    // Each check alone: a forwarding type whose registry entry has modes, and a plain type with none.
    const nothingSet = async () => ({ stop: null, mode: undefined });
    const forwarding = sources({
      runtimeOf: () => FORWARDING,
      capabilitiesOf: () => CLAUDE_CODE_CAPABILITIES,
      readLevel: nothingSet,
    });
    expect(await homeLevelOf(forwarding.all, run)).toEqual(READ_ONLY_LEVEL);
    const noModes = sources({
      capabilitiesOf: () => remoteCapabilities('claude-code', null),
      readLevel: nothingSet,
    });
    expect(await homeLevelOf(noModes.all, run)).toEqual(READ_ONLY_LEVEL);
  });

  it('is the runtime’s default when nothing is set anywhere, as for a chat on this Mac', async () => {
    const { all } = sources({ readLevel: readStops({}) });
    expect(await homeLevelOf(all, run)).toEqual(levelOfMode(MODES, MODES.default));
  });
});

describe('the level the same turn would run at on this Mac', () => {
  const level = (mode: string) => levelOfMode(MODES, mode);
  /** The level of a run whose agent has `stop`, in a chat stored at `stored`. */
  const held = (stop: PermissionStop | null, stored: string | null, start: object = {}) =>
    homeLevelOf(sources({ readLevel: readStops({ [HOME]: stop }), chatMode: () => stored }).all, {
      ...run,
      ...start,
    });

  it('keeps a read-only chat read only, whatever its agent’s level', async () => {
    expect(await held('autonomy', 'plan')).toEqual(level('plan'));
    expect(await held(null, 'plan')).toEqual(level('plan'));
  });

  it('follows the agent up only in a chat whose mode no person set, and always down', async () => {
    expect(await held('autonomy', 'default')).toEqual(level('bypassPermissions'));
    byPerson = true;
    expect(await held('autonomy', 'default')).toEqual(level('default'));
    expect(await held('ask', 'bypassPermissions')).toEqual(level('default'));
  });

  it('is the agent’s when neither the chat nor the start names one, attended or not', async () => {
    byPerson = true;
    expect(await held('autonomy', null)).toEqual(level('bypassPermissions'));
    expect(await held('autonomy', null, { unattended: true })).toEqual(level('bypassPermissions'));
    expect(await held(null, null, { unattended: true })).toEqual(level(MODES.default!));
    // A level the start names still holds, with nothing on the chat's row.
    const sent = { sendMode: 'default', unattended: true };
    expect(await held('autonomy', null, sent)).toEqual(level('default'));
  });

  it('leaves the start’s own bound to hold beside it, as a to-do’s or a stranger’s does', async () => {
    const levels = sources({ readLevel: readStops({ [HOME]: 'autonomy' }) }).all;
    const full = level('bypassPermissions')!;
    const ask = level('default')!;
    /** The level signed for a Full agent's start with this bound, in a chat that stores none. */
    const signed = async (permissionCeiling: TurnPermissionCeiling) => {
      const { kept, home, channel, puts } = signer(levels);
      const runId = '01KJXYKJYW4N8QGQ5W4GB6Y003';
      const start = { sessionId: CHAT, agentId: AGENT, origin: { kind: 'interactive' } };
      kept.keep(
        runId,
        remoteRunInputsOf({ ...start, unattended: true, permissionCeiling } as never, COMPUTER)
      );
      await kept.readLevel(runId);
      await home.putRules(channel, { computerId: COMPUTER, runId, ...run, phase: 'turn' });
      return puts[0]!.rules.level;
    };
    expect(await signed(full)).toEqual([full, full]);
    expect(await signed(ask)).toEqual([ask, full]);
    expect(await signed('runtime-default')).toEqual(['runtime-default', full]);
  });

  it('counts the level a schedule or a chat connection sends, and never rises past it', async () => {
    const sent = (over: object) =>
      remoteRunInputsOf(
        { sessionId: CHAT, agentId: AGENT, origin: { kind: 'interactive' }, ...over } as never,
        COMPUTER
      );
    const relay = sent({ relay: { permissionMode: 'default' } });
    expect(await held('autonomy', 'bypassPermissions', relay)).toEqual(level('default'));
    const task = sent({ task: { permissionMode: 'acceptEdits' }, unattended: true });
    expect(await held('autonomy', 'bypassPermissions', task)).toEqual(level('acceptEdits'));
    // The start's own level is no bound of the start: a clean start stays one.
    expect(relay.permissionCeiling).toBeUndefined();
  });

  it('is read only when the chat’s mode cannot be read, and the default when it is no mode there', async () => {
    const unreadable = sources({
      readLevel: readStops({ [HOME]: 'autonomy' }),
      chatMode: () => {
        throw new Error('unreadable');
      },
    });
    expect(await homeLevelOf(unreadable.all, run)).toEqual(READ_ONLY_LEVEL);
    byPerson = true;
    expect(await held('autonomy', 'no-such-mode')).toEqual(level(MODES.default!));
  });
});

/** The home's signer over the kept rules, as startup composes it, recording each copy it puts. */
function signer(levels: HomeLevelSources) {
  const puts: RulesCopy[] = [];
  const channel: RulesChannel = {
    computerId: COMPUTER,
    async sendControl(_features, encode, parse) {
      const frame = RulesRequestFrameSchema.parse(JSON.parse(encode('c1')!));
      const request = frame.request as { runId: string; copy?: string };
      const read = readRulesCopy(new TextEncoder().encode(request.copy!));
      if (!read.ok) throw new Error(read.reason);
      puts.push(read.copy);
      return { ok: true, body: parse({ runId: request.runId, version: read.copy.version }) };
    },
  };
  const key = generateKeyPairSync('ed25519');
  let version = 0;
  let home: HomeRules | null = null;
  const kept = new RemoteRunRules({
    build: (input) => buildTurnRules({ ...input, chatIds: [input.sessionId] }),
    rules: () => home!,
    channel: () => channel,
    levelOf: (_runId, inputs) => homeLevelOf(levels, inputs),
  });
  home = new HomeRules(
    {
      builder: { rules: (copy) => kept.signRules(copy) },
      versions: { next: () => ++version },
      lease: { leftMs: () => 300_000 },
      sign: (data) => sign(null, data, key.privateKey),
    },
    () => 0
  );
  return { kept, home, channel, puts };
}

describe('G9 on the home’s own level read', () => {
  it('sends a live run a new copy when the agent’s stop is lowered', async () => {
    const stops: Record<string, PermissionStop | null> = { [HOME]: 'autonomy' };
    const { kept, home, channel, puts } = signer(sources({ readLevel: readStops(stops) }).all);
    const runId = '01KJXYKJYW4N8QGQ5W4GB6Y001';
    kept.keep(runId, { computerId: COMPUTER, ...run });
    await kept.readLevel(runId);
    const copy = { computerId: COMPUTER, runId, ...run, phase: 'turn' as const };
    expect((await home.putRules(channel, copy)).ok).toBe(true);
    expect(puts[0]?.rules.level).toEqual(stopLevel('autonomy'));

    stops[HOME] = 'ask';
    expect(await kept.agentChanged(AGENT)).toEqual([runId]);
    expect(puts[1]?.rules.level).toEqual(stopLevel('ask'));
    expect(puts[1]!.version).toBeGreaterThan(puts[0]!.version);
  });
});

describe('the signed copy carries the run’s merged marks (Security S1)', () => {
  /** The copy the home signs for a start with these fields. */
  async function signedFor(over: Partial<TurnStartRequest>) {
    const { kept, home, channel, puts } = signer(sources().all);
    const runId = '01KJXYKJYW4N8QGQ5W4GB6Y002';
    const request = {
      runId,
      attempt: 1,
      sessionId: CHAT,
      agentId: AGENT,
      content: 'Deploy the fix.',
      origin: { kind: 'interactive' },
      wireOrigin: 'chat',
      tier: 'owner',
      ...over,
    } as TurnStartRequest;
    kept.keep(runId, remoteRunInputsOf(request, COMPUTER));
    await kept.readLevel(runId);
    const copy = { computerId: COMPUTER, runId, ...run, phase: 'turn' as const };
    expect((await home.putRules(channel, copy)).ok).toBe(true);
    return puts[0]!.rules;
  }

  it('signs a turn an outside sender started as outsider, whatever its bound says', async () => {
    const outside = await signedFor({
      origin: { kind: 'outside-sender' },
    } as Partial<TurnStartRequest>);
    expect(outside.marks.outsider).toBe(true);
    const owner = await signedFor({});
    expect(owner.marks.outsider).toBe(false);
  });

  it('signs a turn that carries a mark from the work it continues as outsider', async () => {
    const carried = await signedFor({ carriedMarks: { outsider: true } });
    expect(carried.marks.outsider).toBe(true);
  });
});

describe('the agent’s own runtime for a remote run', () => {
  const binding = (type: string | null) => (sessionId: string) =>
    sessionId === CHAT && type !== null ? { runtimeType: type } : undefined;

  it('reads the chat binding’s runtime type first, then the agent’s configured runtime', () => {
    const configured = (agentId: string) => (agentId === AGENT ? 'codex' : undefined);
    expect(agentRuntimeOf(binding('claude-code'), configured)(CHAT, AGENT)).toBe('claude-code');
    expect(agentRuntimeOf(binding(null), configured)(CHAT, AGENT)).toBe('codex');
    expect(agentRuntimeOf(binding(null), () => undefined)(CHAT, AGENT)).toBeNull();
  });
});

describe('a turn that carries its chat on, sent to another computer', () => {
  afterEach(() => setChatTurnRecordDb(undefined));

  it('takes the chat’s bound as this home reads it, and never sends the flag', async () => {
    // Purpose: fails if a computer on an older version would refuse the start for a field it
    // does not know, or if the chat's latest hold is left behind.
    const base = { sessionId: 'remote-carry-on', content: 'Go on.' } as TurnStartRequest;
    setChatTurnRecordDb(createTestDb());
    await ranUnder('remote-carry-on', 'runtime-default');
    expect(boundAtHome({ ...base, continues: true })).toEqual({
      ...base,
      permissionCeiling: 'runtime-default',
      continuationHold: true,
    });
    expect(boundAtHome(base)).toEqual(base);
  });
});
