/**
 * Stop a chat's turn with the stop written on its run, as the Stop button
 * writes it (`routes/session-interrupt.ts`), so every reader of the run (how
 * it ended, how its usage is counted, DOR-5015) knows a stop was asked for.
 *
 * The run record lives in another domain, so start-up hands its two writes in
 * ({@link setChatStopRecord}); until then a stop is asked for without a record.
 *
 * @module services/conversations/chat-messages/sending/recorded-stop
 */
import type { InterruptReceipt } from '@dorkos/shared/types';

/** Writes a stop request on the chat's live run, and later its receipt. */
export interface ChatStopRecord {
  /** Write the request; returns what to hand back with the receipt. */
  request(sessionId: string): unknown;
  /** Write the receipt beside the request `request` returned. */
  receipt(request: unknown, receipt: InterruptReceipt): void;
}

let record: ChatStopRecord | undefined;

/**
 * Hand in the run record's stop writes (start-up, `core-stores.ts`).
 *
 * @param next - The writes, or `undefined` to forget them.
 */
export function setChatStopRecord(next: ChatStopRecord | undefined): void {
  record = next;
}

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
  const written = record?.request(sessionId);
  let receipt: InterruptReceipt;
  try {
    receipt = await interrupt();
  } catch (err) {
    // As the Stop button does: a stop that never reached the runtime says so on the run.
    record?.receipt(written, { outcome: 'failed', reason: 'delivery-failed', runtime: 'unknown' });
    throw err;
  }
  record?.receipt(written, receipt);
  return receipt;
}
