/**
 * Stop a chat's turn with the stop written on its run, as the Stop button
 * writes it (`routes/session-interrupt.ts`), so every reader of the run (how
 * it ended, how its usage is counted, DOR-5015) knows a stop was asked for.
 *
 * @module services/conversations/chat-messages/sending/recorded-stop
 */
import type { InterruptReceipt } from '@dorkos/shared/types';
import { recordStopReceipt, recordStopRequest } from '../../../runs/index.js';

/**
 * Write the stop on the chat's live run, ask the runtime, then write its receipt.
 *
 * @param sessionId - The chat.
 * @param interrupt - Asks the chat's runtime to stop its turn.
 * @returns The runtime's receipt.
 */
export async function stopWithRecord(
  sessionId: string,
  interrupt: () => Promise<InterruptReceipt>
): Promise<InterruptReceipt> {
  const stoppedRun = recordStopRequest(sessionId, { via: 'stop' });
  const receipt = await interrupt();
  recordStopReceipt(stoppedRun, receipt);
  return receipt;
}
