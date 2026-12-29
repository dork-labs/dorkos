/**
 * What a moved chat route's work answers when it throws: the `/api` chain's own answer, logged the
 * same way (`middleware/error-handler.ts`), as a refusal the mount can send (DOR-4978). The mount
 * runs after no route, so without this every fault would lose the sentence its hand route sent.
 *
 * @module routes/chat-work-answer
 */
import type { Problem } from '@dorkos/shared/problem';
import { errorReply, logRequestError } from '../middleware/error-handler.js';

/** A refusal the work answered with, as the problem its hand route sent. */
export interface ChatWorkRefusal {
  readonly refused: Problem;
}

/**
 * Run one chat route's work; anything it throws is logged and answered as the chain answered it.
 *
 * @param method - The route's method, for the log.
 * @param path - The route's path, for the log.
 * @param work - What the route did.
 */
export async function chainAnswered<T>(
  method: string,
  path: string,
  work: () => Promise<T>
): Promise<T | ChatWorkRefusal> {
  try {
    return await work();
  } catch (thrown) {
    const err = thrown instanceof Error ? thrown : new Error(String(thrown));
    logRequestError(err, method, path);
    return { refused: errorReply(err).body };
  }
}
