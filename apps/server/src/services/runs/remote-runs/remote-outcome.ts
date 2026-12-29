/**
 * What the `start_turn` handler does with a remote start's outcome (spec
 * `space-computer-contract` §5.2 items 4 and 5; step W15). Pure: one step
 * per outcome, so the table is read and tested in one place.
 *
 * - **Accepted, or already held:** wait for the `started` fact.
 * - **No answer** (the connection dropped, or the request timed out): wait.
 *   The start may have reached the computer, so the run keeps `starting` and
 *   nothing cancels it; the computer's next status decides (`same-boot.ts`).
 * - **Back in line** (transition 8), never cancelled: a busy chat waits
 *   `chat_busy`; `rules_missing` sends the copy again and repeats the start
 *   once, and a second waits `computer_not_ready`; `not_this_computer` waits
 *   `moving`, and with no move under way is a fault on the computer's record
 *   (`noLease`, W18), since the home sends only where the lease is named; a start nothing of which left the home waits for its cause.
 * - **Cancelled** from `starting` (transition 9): any other refusal at the
 *   door, a start a stop on the home kept from leaving (`stopped`), and a
 *   start too large to send, which `start()` refuses before
 *   anything is saved and so only reaches here from an older saved start.
 *
 * @module services/runs/remote-runs/remote-outcome
 */
import type { WaitReason } from '@dorkos/shared/turn-port';
import type { RemoteStartOutcome } from '../../core/hub-relay/remote-face/remote-face.js';

/** One step of the handler after a remote start. */
export type RemoteHandOverStep =
  | { readonly kind: 'await' }
  | { readonly kind: 'requeue'; readonly wait: WaitReason; readonly noLease?: true }
  | { readonly kind: 'resend' }
  | { readonly kind: 'cancel'; readonly why: string };

/**
 * The step for one outcome.
 *
 * @param outcome - What the remote face answered.
 * @param resent - Whether this start was already sent again after `rules_missing`.
 */
export function remoteHandOverStep(
  outcome: RemoteStartOutcome,
  resent: boolean
): RemoteHandOverStep {
  if (outcome.kind === 'no_answer') return { kind: 'await' };
  if (outcome.kind === 'not_sent') {
    if (outcome.why === 'too_large') return { kind: 'cancel', why: 'too_large' };
    // A stop recorded on the home before the start left: it ends here, stopped (W16).
    if (outcome.why === 'stopped') return { kind: 'cancel', why: 'stopped' };
    return {
      kind: 'requeue',
      wait: outcome.why === 'computer_away' ? 'computer_away' : 'computer_not_ready',
    };
  }
  const { answer } = outcome;
  if ('accepted' in answer) return { kind: 'await' };
  switch (answer.refused) {
    case 'already_held':
      return { kind: 'await' };
    case 'chat_busy':
      return { kind: 'requeue', wait: 'chat_busy' };
    case 'rules_missing':
      return resent ? { kind: 'requeue', wait: 'computer_not_ready' } : { kind: 'resend' };
    case 'not_this_computer':
      return { kind: 'requeue', wait: 'moving', noLease: true };
    default:
      return { kind: 'cancel', why: answer.refused };
  }
}
