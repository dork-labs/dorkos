/**
 * A run for another computer that its home refuses before it is sent: it ends
 * `refused` with the reason's own words, as a turn refused on this Mac's own
 * seam does, so every caller says why the way it already does. It passes
 * through `starting` and `started` in one write, owned by this process and
 * never by the computer, which hears nothing of it. Its words come back as a
 * draft where a person wrote them, since they were never delivered.
 *
 * @module services/runs/remote-runs/refused-at-home
 */
import type { RunStore, TurnRun } from '../run-store.js';

/**
 * End a queued run as refused. Call it inside the transaction that decided so.
 *
 * @param runs - The run store.
 * @param run - The run, `queued`.
 * @param refusal - Why, in the words its caller is told.
 */
export function refuseAtHome(
  runs: Pick<RunStore, 'move' | 'stamp' | 'epoch'>,
  run: TurnRun,
  refusal: string
): void {
  const starting = runs.move(run, 'starting', {
    ownerEpoch: runs.epoch,
    leaseUntil: null,
    waitReason: null,
  });
  const started = runs.move(starting, 'started', { startedAt: runs.stamp() });
  runs.move(started, 'ended', {
    ending: 'refused',
    endedAt: runs.stamp(),
    endingDetail: { ...started.endingDetail, refusal },
  });
}
