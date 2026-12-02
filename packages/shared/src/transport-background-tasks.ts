/**
 * The Transport slice for a chat's background tasks: stopping one, and
 * stopping all of them ("Stop all background work", DOR-3844).
 *
 * @module shared/transport-background-tasks
 */
import type { BackgroundStopAnswer } from './agent-runtime.js';
import type { InterruptReceipt } from './schemas.js';

/** A chat's background tasks, as a window stops them. */
export interface BackgroundTaskTransport {
  /**
   * Stop a running background task.
   *
   * Answers the same {@link InterruptReceipt} vocabulary `interruptSession`
   * does. A missing task is a 404/409 rather than a receipt — a receipt is what
   * a stop that reached a real task concluded.
   *
   * @param sessionId - The parent session containing the task
   * @param taskId - The background task to stop
   * @returns The receipt naming which of the five endings the stop reached
   */
  stopTask(
    sessionId: string,
    taskId: string
  ): Promise<{ receipt: InterruptReceipt; taskId: string }>;
  /**
   * Stop every background task the chat holds, whichever reply started it
   * ("Stop all background work", DOR-3844). Answers what became of it, never a
   * count: `none`, `ended`, `may-remain` or `unsupported`.
   *
   * @param sessionId - The chat
   * @param requestId - A fresh id per press, so a retry saves one line
   */
  stopBackgroundWork(
    sessionId: string,
    requestId: string
  ): Promise<{ answer: BackgroundStopAnswer }>;
}
