/**
 * The limit on sending a run again to a computer that keeps letting it go
 * (spec `space-computer-contract` §5.2 item 6; step W20 S2). A computer that
 * cannot save a run's start (a full disk) runs nothing and says nothing: its
 * status, in contact, neither holds nor owes the run, so the home sends it
 * again. This counts those sends, on the run itself:
 *
 * - **Each waits longer** than the one before, by the outbox's own waits.
 * - **Only that case counts.** While the computer is away, asleep, busy or not
 *   ready, no start is sent, so none is counted. A run that goes to another
 *   computer starts from none.
 * - **The count is in the run's `ending_detail`**, with the time of the next
 *   try, so a restart of the home neither forgets it nor sends early.
 * - **At {@link EFFECT_MAX_ATTEMPTS} the run is cancelled**, instead of sent, as
 *   `start_failed`, which its caller says in its usual way; a person's words
 *   come back as a draft. Never while its last start could still arrive
 *   (`RemoteLeases.isSettled`): it is sent once more, and that send's answer says.
 *
 * @module services/runs/remote-runs/unsaved-starts
 */
import type { RunEndingDetail } from '../run-types.js';
import { EFFECT_MAX_ATTEMPTS, retryDelayMs } from '../effects/worker.js';

/** Why a run given up on is cancelled: what every caller already has a line for. */
export const START_GIVEN_UP = 'start_failed';

type Detail = Pick<RunEndingDetail, 'unsavedStarts' | 'cancelledBecause'>;

/**
 * Count one more start its computer let go of.
 *
 * @param detail - The run's ending detail.
 * @param hostId - The computer it was sent to, `dork:host:` and a ULID.
 * @param now - The clock, epoch ms.
 */
export function countUnsavedStart(
  detail: Detail,
  hostId: string,
  now: number
): NonNullable<RunEndingDetail['unsavedStarts']> {
  const before = detail.unsavedStarts?.hostId === hostId ? detail.unsavedStarts.count : 0;
  const count = before + 1;
  return { hostId, count, nextAt: now + retryDelayMs(count) };
}

/**
 * Whether a computer has let a run go as often as it may.
 *
 * @param detail - The run's ending detail.
 * @param hostId - The computer it would go to.
 */
export function startsSpent({ unsavedStarts }: Detail, hostId: string): boolean {
  return unsavedStarts?.hostId === hostId && unsavedStarts.count >= EFFECT_MAX_ATTEMPTS;
}

/**
 * When a run may be sent to a computer again, or `null` for now. Never longer
 * than its own wait, so a clock set back does not hold it.
 *
 * @param detail - The run's ending detail.
 * @param hostId - The computer it would go to.
 * @param now - The clock, epoch ms.
 */
export function nextStartAt(detail: Detail, hostId: string, now: number): number | null {
  const unsaved = detail.unsavedStarts;
  if (unsaved?.hostId !== hostId || unsaved.nextAt <= now) return null;
  return Math.min(unsaved.nextAt, now + retryDelayMs(unsaved.count));
}

/**
 * The computer a run was given up on, or `null` for a run that ended any other way.
 *
 * @param detail - The run's ending detail.
 */
export function givenUpOn(detail: Detail): string | null {
  const hostId = detail.unsavedStarts?.hostId;
  if (hostId === undefined || detail.cancelledBecause !== START_GIVEN_UP) return null;
  return startsSpent(detail, hostId) ? hostId : null;
}
