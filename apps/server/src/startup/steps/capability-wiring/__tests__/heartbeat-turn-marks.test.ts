/**
 * Why a beat's turn starts marked reaches the mark record under the chat's first id, whatever id
 * the beat launched it by (spec `fewer-asks` §8.2.1): the record takes it by the first id when the
 * turn starts. Through the real launcher and the real startup port.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createBeatTurnLauncher } from '../../../../services/heartbeats/beat-launch.js';
import {
  linkSessionId,
  resetSessionKeys,
} from '../../../../services/session/resolution/session-key-registry.js';
import {
  resetBeatStartSources,
  takeBeatStartSources,
} from '../../../../services/core/turn-power/mark-record/beat-start-sources.js';
import { heartbeatTurnMarks } from '../heartbeat-turn-marks.js';

/** A beat launch on `sessionId`, with why it starts marked when given. */
function launchOn(sessionId: string, startSources?: [{ kind: 'unknown' }]) {
  const launcher = createBeatTurnLauncher(() => undefined, heartbeatTurnMarks.beatStartSources);
  return launcher.launch({
    sessionId,
    messageId: 'm1',
    agentId: 'agent-juno',
    ...(startSources ? { startSources } : {}),
    onSettled: () => undefined,
  } as never);
}

afterEach(() => {
  resetSessionKeys();
  resetBeatStartSources();
});

describe("a beat's start sources", () => {
  it('are kept under the chat’s first id when the beat launches by a later one', async () => {
    linkSessionId('chat-first', 'chat-later');
    await launchOn('chat-later', [{ kind: 'unknown' }]);
    expect(takeBeatStartSources('chat-later')).toEqual([]);
    expect(takeBeatStartSources('chat-first')).toEqual([{ kind: 'unknown' }]);
  });

  it('are cleared by a later clean launch in the same chat, so none is left stale', async () => {
    await launchOn('chat-first', [{ kind: 'unknown' }]);
    await launchOn('chat-first');
    expect(takeBeatStartSources('chat-first')).toEqual([]);
  });
});
