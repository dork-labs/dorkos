/**
 * What an ended run's background work is decided at (spec
 * `computer-side-starts-alone` §5.1, condition 2; C11-3): the frozen level is
 * read from the newest turn record across a re-key, and the call's facts are
 * held no looser than that level.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import type { StreamEvent } from '@dorkos/shared/types';
import { CopyViews } from '../../../services/core/hub-relay/rules-copy/copy-views.js';
import {
  RemoteRunRules,
  installRemoteRunRules,
} from '../../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { buildTurnRules } from '../../../services/core/turn-power/turn-rules/builder.js';
import { recordTurnLevels } from '../../../services/core/turn-power/turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import {
  linkSessionId,
  resetSessionKeys,
} from '../../../services/session/resolution/session-key-registry.js';
import { turnLevelAtEnd } from '../background-calls.js';
import { factsAtFrozenLevel } from '../in-session-call.js';

const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;
const level = (mode: string) => levelOfMode(MODES, mode)!;

afterEach(() => resetSessionKeys());

/** A runtime wrapped the way the registry wraps it, each chat at its stored mode. */
function wrapped(stored: Record<string, string>): AgentRuntime {
  const runtime = {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    async *sendMessage(): AsyncGenerator<StreamEvent> {
      yield { type: 'done', data: {} } as StreamEvent;
    },
  } as unknown as AgentRuntime;
  return recordTurnLevels(runtime, (id) => stored[id] ?? null);
}

async function send(runtime: AgentRuntime, sessionId: string) {
  for await (const _event of runtime.sendMessage(sessionId, 'hi', {})) {
    // drained
  }
}

/** A Claude Code run of a chat as it ends, owned by `ownerEpoch`. */
const ended = (sessionId: string, ownerEpoch: string, runtime = 'claude-code') => ({
  id: 'run-made-up',
  sessionId,
  ownerEpoch,
  runtime,
});

describe('the level a run ended at', () => {
  it('is the newest record across a re-key, never a stale one under the run’s own id', async () => {
    const [filed, canonical] = ['chat-filed-made-up', 'chat-canonical-made-up'];
    linkSessionId(filed, canonical);
    const runtime = wrapped({ [canonical]: 'bypassPermissions', [filed]: 'default' });
    // An older turn left Full under the id the run keeps; the turn that just ended ran at Default.
    await send(runtime, canonical);
    await send(runtime, filed);
    expect(turnLevelAtEnd(ended(canonical, 'epoch-made-up'))?.level).toEqual(level('default'));
  });
});

describe('the level a run on another computer ended at', () => {
  const REMOTE = 'host:01KJXYKJYW4N8QGQ5W4GB6YH01:01KJXYKJYW4N8QGQ5W4GB6YB01';
  const CHAT = 'chat-elsewhere-made-up';
  const TEAMMATE = [{ roomId: 'room-made-up', authorId: 'member-made-up' }];

  /** The home's kept rules for one run, whose agent's level reads as `read`. */
  async function held(read: () => Promise<TurnPermissionLevel>, inputs = {}) {
    const kept = new RemoteRunRules({
      build: (input) => buildTurnRules({ ...input, chatIds: [input.sessionId] }),
      rules: () => ({ views: new CopyViews(() => 0) }) as never,
      channel: () => null,
      levelOf: read,
    });
    const run = { computerId: 'cmp-otter', sessionId: CHAT, agentId: 'agent-made-up', ...inputs };
    kept.keep('run-made-up', run);
    installRemoteRunRules(kept);
    return kept;
  }

  beforeEach(async () => {
    // An earlier turn of the chat ran on this computer, at Full.
    await send(wrapped({ [CHAT]: 'bypassPermissions' }), CHAT);
  });
  afterEach(() => installRemoteRunRules(null));

  it('is the strictest of what the home held it to, with its marks, never a turn here', async () => {
    const kept = await held(async () => level('acceptEdits'), {
      permissionCeiling: level('default'),
      marks: { teammate: TEAMMATE },
    });
    await kept.readLevel('run-made-up');
    kept.addMarks('run-made-up', { outsider: true });
    expect(turnLevelAtEnd(ended(CHAT, REMOTE))).toEqual({
      level: level('default'),
      marks: { outsider: true, teammate: TEAMMATE },
    });
  });

  it.each([
    ['nobody read it', async () => {}, {}],
    ['a stranger’s bound names no level', readIt, { permissionCeiling: 'runtime-default' }],
    ['the home restarted since', async () => installRemoteRunRules(null), {}],
  ] as const)('is none when %s', async (_why, then, inputs) => {
    await then(await held(async () => level('default'), inputs));
    expect(turnLevelAtEnd(ended(CHAT, REMOTE))).toBeUndefined();
  });

  it('is none when it could not be read, even once a later read worked', async () => {
    let read = async (): Promise<TurnPermissionLevel> => Promise.reject(new Error('unreadable'));
    const kept = await held(() => read());
    await readIt(kept);
    read = async () => level('default');
    await readIt(kept);
    expect(turnLevelAtEnd(ended(CHAT, REMOTE))).toBeUndefined();
  });

  it('is none for a runtime whose helpers never call DorkOS after a turn', async () => {
    await readIt(await held(async () => level('default')));
    expect(turnLevelAtEnd(ended(CHAT, REMOTE, 'codex'))).toBeUndefined();
  });
});

/** Have the home read the run's level. */
async function readIt(kept: RemoteRunRules): Promise<void> {
  await kept.readLevel('run-made-up');
}

describe('the facts an ended run’s helper call carries', () => {
  const live = async () => ({
    sessionTurnFacts: Object.freeze({
      chosenFull: true,
      ceilinged: false,
      runtime: 'claude-code',
      runningMode: 'bypassPermissions',
      neverAsks: false,
    }),
  });

  it('is held as by a ceiling, never Full, when the run ended carrying a mark, even at Full', async () => {
    const facts = factsAtFrozenLevel(live, {
      level: level('bypassPermissions'),
      marks: { outsider: true },
    });
    expect((await facts('probe.read'))?.sessionTurnFacts).toMatchObject({
      chosenFull: false,
      ceilinged: true,
    });
  });

  it('starts nothing above the frozen level: the running mode is clamped to it', async () => {
    const facts = factsAtFrozenLevel(live, { level: level('default'), marks: {} });
    expect((await facts('probe.read'))?.sessionTurnFacts).toMatchObject({
      chosenFull: false,
      ceilinged: true,
      runningMode: 'default',
    });
  });
});
