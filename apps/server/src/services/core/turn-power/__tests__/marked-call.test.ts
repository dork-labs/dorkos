/**
 * A call decided as a marked turn's (`running-turn-marks.ts`): inside it every reader of the calling
 * chat's marks reads the outsider mark, from no known source; outside it, for another chat, and
 * once it ends, each chat reads as itself.
 *
 * @vitest-environment node
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  linkSessionId,
  primaryOf,
  resetSessionKeys,
} from '../../../session/resolution/session-key-registry.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { sendingChatSources } from '../chat-outside-words.js';
import { addEverSources, resetLiveOutsiderTurns } from '../live-outsider-turns.js';
import {
  callIsMarked,
  giveBackMarks,
  followRunningTurn,
  lateMarksOf,
  resetRunningTurnMarks,
  runAsMarkedCall,
  type LateMarks,
} from '../running-turn-marks.js';
import { mergeMarks } from '../turn-marks.js';
import { allowOwnRoomReply, unmarkedOrMarkedOnlyFrom, writeBackHold } from '../marks-from.js';
import { ownRoomSource } from '../mark-record/own-room-words.js';
import { keptGateHolds } from '../outsider-turn.js';
import { marksOf, recordTurnLevels } from '../turn-levels.js';

const CALLER = { sessionId: 'chat-calling', agentPath: '/agents/juno', primaryOf };

afterEach(() => {
  resetSessionKeys();
  resetLiveOutsiderTurns();
  resetRunningTurnMarks();
});

/** Run one clean turn on a chat, so its level is its own. */
async function cleanTurn(sessionId: string): Promise<void> {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'default'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', {})) {
    // drain
  }
}

it('hands a turn what an earlier one gives back to the chat as this one is followed', () => {
  const chat = 'chat-tide';
  // The work a turn before both left running.
  followRunningTurn([chat], chat, () => true);
  let over = false;
  let gone = false;
  followRunningTurn([chat], chat, () => {
    if (!over) return true;
    if (gone) return false;
    gone = true;
    giveBackMarks(chat, { marks: { outsider: true }, letThrough: true }, mergeMarks);
    return false;
  });
  over = true;
  const landed: (LateMarks | undefined)[] = [];
  followRunningTurn([chat], chat, (_ids, own) => landed.push(own) > 0);
  expect(landed).toEqual([
    expect.objectContaining({ marks: { outsider: true }, letThrough: true }),
  ]);
  expect(lateMarksOf(chat)).toBeUndefined();
});

describe('a call decided as marked', () => {
  it('reads marked for its own chat alone', async () => {
    linkSessionId(CALLER.sessionId, 'chat-calling-later-id');
    await runAsMarkedCall(CALLER, async () => {
      expect(marksOf(CALLER.sessionId, CALLER.agentPath)).toMatchObject({ outsider: true });
      expect(keptGateHolds(CALLER.sessionId, CALLER.agentPath)).toBe(true);
      expect(callIsMarked('chat-calling-later-id')).toBe(true);
      // A reader that names no chat is read through its agent.
      expect(callIsMarked(undefined, CALLER.agentPath)).toBe(true);
      expect(callIsMarked(undefined, '/agents/bo')).toBe(false);
      expect(marksOf('another-chat-of-juno', CALLER.agentPath)).toEqual({});
    });
    expect(marksOf(CALLER.sessionId, CALLER.agentPath)).toEqual({});
  });

  it('marks nothing outside the call while it waits', async () => {
    const finish: Array<() => void> = [];
    const call = runAsMarkedCall(CALLER, () => new Promise<void>((done) => finish.push(done)));
    expect(finish).toHaveLength(1);
    expect(marksOf(CALLER.sessionId, CALLER.agentPath)).toEqual({});
    expect(marksOf(undefined, CALLER.agentPath)).toEqual({});
    finish.forEach((done) => done());
    await call;
  });

  it('ends for work the call left running, when it returns and when it throws', async () => {
    const readLater = () => AsyncLocalStorage.bind(() => callIsMarked(CALLER.sessionId));
    const returned = await runAsMarkedCall(CALLER, async () => {
      const later = readLater();
      expect(later()).toBe(true);
      return later;
    });
    expect(returned()).toBe(false);

    const kept: Array<() => boolean> = [];
    const failing = runAsMarkedCall(CALLER, async () => {
      kept.push(readLater());
      throw new Error('the tool failed');
    });
    await expect(failing).rejects.toThrow('the tool failed');
    expect(kept.map((later) => later())).toEqual([false]);
  });

  it('names no source, so no rule for a known source lets it through', async () => {
    await cleanTurn(CALLER.sessionId);
    addEverSources(CALLER.sessionId, [ownRoomSource('room-1')]);
    const read = () => ({
      writeBack: unmarkedOrMarkedOnlyFrom(CALLER.sessionId, CALLER.agentPath, 'conn-1'),
      ownRoom: allowOwnRoomReply(CALLER.sessionId, 'room-1', CALLER.agentPath),
      sources: sendingChatSources(CALLER.sessionId)?.length,
    });
    expect(read()).toEqual({ writeBack: true, ownRoom: true, sources: 1 });
    await runAsMarkedCall(CALLER, async () => {
      expect(read()).toEqual({ writeBack: false, ownRoom: false, sources: undefined });
      expect(writeBackHold(CALLER.sessionId, 'conn-1', CALLER.agentPath)).toBe('start-not-clean');
    });
  });
});
