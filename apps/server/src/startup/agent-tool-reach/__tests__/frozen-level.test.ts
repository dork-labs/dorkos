/**
 * What an ended run's background work is decided at (spec
 * `computer-side-starts-alone` §5.1, condition 2; C11-3): the frozen level is
 * read from the newest turn record across a re-key, and the call's facts are
 * held no looser than that level.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import type { StreamEvent } from '@dorkos/shared/types';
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

describe('the level a run ended at', () => {
  it('is the newest record across a re-key, never a stale one under the run’s own id', async () => {
    const [filed, canonical] = ['chat-filed-made-up', 'chat-canonical-made-up'];
    linkSessionId(filed, canonical);
    const runtime = wrapped({ [canonical]: 'bypassPermissions', [filed]: 'default' });
    // An older turn left Full under the id the run keeps; the turn that just ended ran at Default.
    await send(runtime, canonical);
    await send(runtime, filed);
    expect(turnLevelAtEnd({ sessionId: canonical })?.level).toEqual(level('default'));
  });
});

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
