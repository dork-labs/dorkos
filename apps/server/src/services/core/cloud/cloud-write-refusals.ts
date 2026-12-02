/**
 * The answers a DorkOS account write gives when it did not happen, as plain
 * values: shared by the hand routes (`routes/cloud-write-answers.ts`,
 * `routes/cloud-communities-common.ts`) and the account doors the capability
 * mount serves (`cloud-account-capabilities.ts`), so the two say the same.
 *
 * **They answer 200.** A refusal a plan change would lift is an answer the
 * write obtained, not a failure of the route: the client's `fetchJSON` throws
 * on every non-2xx and would bury the service's own words in an exception.
 * The `{ ok: false, problem }` envelope carries the service's status inside
 * `problem.status`, so nothing is lost.
 *
 * @module services/core/cloud/cloud-write-refusals
 */
import type { Problem } from '@dork-labs/cloud-api';
import type { CloudCommunityRefusal } from '@dorkos/shared/cloud-schemas';

import { logger, logError } from '../../../lib/logger.js';
import { isAbsent, problemOf } from './v1-client.js';

/** What a refusal envelope looks like on the wire, whichever account write produced it. */
export type CloudWriteRefusal = { ok: false; problem: Problem } | { ok: false; message: string };

/** Said, with HTTP 200, by every account write while this computer is not linked. */
export const NOT_LINKED: CloudWriteRefusal = {
  ok: false,
  message: 'This instance is not linked to a DorkOS account.',
};

/** What a person reads when the hosting service could not be reached. */
export const SPACE_UNREACHABLE = 'Couldn’t reach your DorkOS account. Try again.';

/** What a hosted-space write says while this DorkOS is not linked to an account. */
export const SPACE_NOT_LINKED = 'This DorkOS is not linked to a DorkOS account.';

/** How one write words the refusals the service did not describe. */
export interface WriteFailureWording {
  /** What was being done, for the log line. */
  what: string;
  /**
   * What to tell the person when the service answers "not found". The service
   * gives the same answer for a route it does not serve and for a thing the
   * write named that it cannot find, so this one sentence has to be true in
   * both cases. Without it, such a refusal is passed through like any other.
   */
  absent?: string;
  /**
   * What to tell the person when the service gave no answer it could read (a
   * timeout, a broken body) for a write that may have done something anyway.
   * Without it, such a failure reads as the account being out of reach.
   */
  unconfirmed?: string;
}

/**
 * A failed account write's answer: the service's own refusal verbatim, or one
 * plain sentence of ours. A "not found" is the exception: its words are
 * written for developers, so a write that can meet one names its own sentence
 * in `wording.absent`.
 *
 * @param error - The value the write rejected with.
 * @param wording - What was being done, and what to say when it is not served.
 */
export function cloudWriteRefusal(error: unknown, wording: WriteFailureWording): CloudWriteRefusal {
  if (wording.absent !== undefined && isAbsent(error)) {
    return { ok: false, message: wording.absent };
  }
  const problem = problemOf(error);
  if (problem !== null) return { ok: false, problem };
  logger.warn(`[Cloud] Could not ${wording.what}`, logError(error));
  return {
    ok: false,
    message: wording.unconfirmed ?? 'Couldn’t reach your DorkOS account. Try again shortly.',
  };
}

/**
 * A failed hosted-space write's answer: the service's own problem envelope
 * when it described the refusal, otherwise one plain sentence, never the
 * error's own text. Marked `mayExist` when the write may still have gone
 * through: the service could not be reached, or it answered with a server
 * error (5xx), which does not say nothing was made.
 *
 * @param error - What the write rejected with.
 * @param what - What was being done, for the log line.
 */
export function spaceWriteRefusal(error: unknown, what: string): CloudCommunityRefusal {
  const problem = problemOf(error);
  if (problem !== null) {
    return { ok: false, problem, ...(problem.status >= 500 ? { mayExist: true as const } : {}) };
  }
  // A Problem was answered above, so this is a failure with no code to name.
  logger.warn(`[Cloud] Could not ${what}`, logError(error));
  return { ok: false, message: SPACE_UNREACHABLE, mayExist: true };
}
