/**
 * Whether a launched turn is waiting on a person, told to its run record
 * (spec `turns-survive-restarts` §4.7, §7.3; DOR-5602).
 *
 * A turn waits on a person while its chat's projector holds something only a
 * person can answer: a question or a tool approval from any runtime (Claude
 * Code, Codex, OpenCode, Doe), or an in-session capability hold. The projector
 * already folds every one of them into its `blocked` lifecycle, bounded by
 * {@link SessionStateProjector.hasPendingInteractions} (an ask past its park
 * ceiling, a hold past its cap). So this module reads that one answer and sends
 * `waiting_on_person` when it turns true and `resumed_from_person` when it turns
 * false, whichever way the wait ended: answered, cancelled, expired, the hold's
 * cap, or the turn itself ending.
 *
 * The record keeps the latest of the two. A turn the process lost while it
 * waited is then decided `waited_on_you` by recovery: nothing carries it on,
 * and the person sees the line that DorkOS restarted while it waited on them.
 *
 * @module services/session/message-dispatcher/person-wait
 */
import { onProjectorStatusChange } from '../projector/status-change.js';
import type { SessionStateProjector } from '../session-state-projector.js';
import { reportRun } from './run-feed.js';

/**
 * How often a turn that waits is looked at again with nothing new said. A
 * wait can end by time alone (a capability hold past its cap stops counting
 * while the projector stays `blocked`), and no lifecycle change marks that.
 */
export const PERSON_WAIT_RECHECK_MS = 15_000;

/**
 * Watch one launched turn's waits on a person and tell its run each change.
 *
 * Starts at `turn_start` and must be stopped before the turn's run ends: the
 * stop tells the run the wait is over if it still was, so only a turn the
 * process lost mid-wait is left marked as waiting.
 *
 * @param runId - The turn's run.
 * @param projector - The chat's projector, which folds every wait.
 * @param now - The clock, for tests.
 * @returns The stop.
 */
export function watchPersonWaits(
  runId: string,
  projector: Pick<SessionStateProjector, 'sessionId' | 'getStatus' | 'hasPendingInteractions'>,
  now: () => number = Date.now
): () => void {
  let waiting = false;
  let recheck: ReturnType<typeof setInterval> | undefined;
  const tell = (next: boolean): void => {
    if (next === waiting) return;
    waiting = next;
    reportRun({ kind: next ? 'waiting_on_person' : 'resumed_from_person', runId });
    if (next && recheck === undefined) {
      recheck = setInterval(look, PERSON_WAIT_RECHECK_MS);
      recheck.unref?.();
    } else if (!next && recheck !== undefined) {
      clearInterval(recheck);
      recheck = undefined;
    }
  };
  const look = (): void =>
    tell(projector.getStatus().lifecycle === 'blocked' && projector.hasPendingInteractions(now()));
  // The projector's id moves with a rekey, so it is read at each change, never kept.
  const off = onProjectorStatusChange((update) => {
    if (update.sessionId === projector.sessionId) look();
  });
  look();
  return () => {
    off();
    tell(false);
  };
}
