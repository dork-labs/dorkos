/** The first message's sender stamp, using the same store as later chat messages. */
import type { StartServices } from './start-services.js';
import { logError, logger } from '../../../../lib/logger.js';
import type { ChatCaller } from '../chat-message-service.js';
import { getChatMessageService } from '../chat-message-current.js';
import { getWorkClaims } from '../../claims/work-claim-current.js';

/** Stamp before launch, and settle under the accepted canonical id or discard on refusal. */
export async function stampStartMessage(
  caller: ChatCaller | null,
  sessionId: string,
  prompt: string,
  messageId: string
): Promise<{ content: string; settle: (canonical: string | null) => void }> {
  const service = getChatMessageService();
  const stamp =
    caller && service ? await service.beginStart(caller, sessionId, prompt, messageId) : null;
  return {
    content: stamp?.content ?? prompt,
    settle: (canonical) => {
      if (stamp) service?.settleStart(stamp.id, canonical);
    },
  };
}

/**
 * Remove what a launch that never started left under its id. The id was minted
 * by this tool a moment ago, so nothing else can hold it; a failure to delete is
 * logged, never thrown over the refusal the caller is about to get.
 */
export async function discardUnstartedSession(
  services: StartServices,
  sessionId: string,
  messageId?: string
): Promise<void> {
  // Work it claimed goes back, so the agent's other chats can take it (DOR-4019).
  getWorkClaims()?.releaseSession(sessionId, 'the chat never started');
  // The outside-words note `session_start` wrote before the launch, which nothing will read again,
  // and the notes a cleared launch left: its cleared state and its start's card.
  services.forgetRoomTurnWords(sessionId);
  services.forgetClearedSpinOff(sessionId);
  if (messageId !== undefined) services.forgetSpinOffLaunch(messageId);
  try {
    await services.runtimeRegistry.discardSessionSettings(sessionId);
  } catch (err) {
    logger.warn('[session_start] could not remove the settings of a session that never started', {
      sessionId,
      ...logError(err),
    });
  }
}
