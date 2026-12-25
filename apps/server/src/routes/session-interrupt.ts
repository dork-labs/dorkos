import type { InterruptReceipt, InterruptSessionResponse } from '@dorkos/shared/schemas';
import { logError, logger } from '../lib/logger.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { getRunRecord } from '../services/runs/index.js';
import { stopChatTurn } from '../services/runs/intents/stop-chat-turn.js';
import {
  prepareComposerStartStop,
  stopExpectedExtensionStart,
} from '../services/runs/run-stops.js';
import { CapabilityToolError } from '../services/core/capabilities/capability-definition.js';
import {
  clearQueuedMessages,
  peekProjector,
  stoppedAStartingTurn,
} from '../services/session/index.js';
import { withdrawAsksAfterIdleStop } from '../services/session/turn-stream/withdrawn-asks.js';

/** Apply the composer's Stop after the existing capability has verified the chat. */
export async function interruptSessionChat(
  sessionId: string,
  expectedRunId?: string
): Promise<InterruptSessionResponse> {
  const store = getRunRecord()?.store;
  if (expectedRunId !== undefined) {
    const result = store && stopExpectedExtensionStart(store, sessionId, expectedRunId);
    if (!result) throw new CapabilityToolError({ code: 'SESSION_START_CHANGED' });
    return { ...result, cancelledQueued: [] };
  }
  const retained = store && prepareComposerStartStop(store, sessionId);
  if (retained) {
    const cancelledQueued = clearQueuedMessages(sessionId);
    try {
      return { ...retained(), cancelledQueued };
    } catch (err) {
      logger.warn('[POST /interrupt] could not save the original start Stop', {
        sessionId,
        ...logError(err),
      });
      return { receipt: { outcome: 'failed', runtime: 'unknown' }, cancelledQueued };
    }
  }

  const runtime = await runtimeRegistry.resolveForSession(sessionId);
  // Empty the queue before asking the runtime: the ending turn must not release
  // the next message. Return removed words on every outcome, including failure.
  const cancelledQueued = clearQueuedMessages(sessionId);
  try {
    // Through the turn port; a turn it did not start is stopped at the runtime (W9).
    const receipt = await stopChatTurn(
      sessionId,
      { via: 'stop' },
      async (): Promise<InterruptReceipt> => {
        const answer = await runtime.interruptQuery(sessionId);
        // Nothing in the runtime yet, but the turn getting ready will end without its words.
        return answer.outcome === 'not-running' && stoppedAStartingTurn(sessionId)
          ? { outcome: 'acked', runtime: runtime.type }
          : answer;
      }
    );
    withdrawAsksAfterIdleStop(peekProjector(sessionId), receipt, runtime, sessionId);
    return { receipt, cancelledQueued };
  } catch (err) {
    logger.warn('[POST /interrupt] interrupt threw; queue was still cleared', {
      sessionId,
      ...logError(err),
    });
    // The run already has its `failed` receipt (`stopChatTurn`).
    const receipt: InterruptReceipt = {
      outcome: 'failed',
      reason: 'delivery-failed',
      runtime: runtime.type,
    };
    return { receipt, cancelledQueued };
  }
}
