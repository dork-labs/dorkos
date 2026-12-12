/**
 * A stop or pause asked after a run ended, for the background work it left
 * (spec `computer-side-starts-alone` §5.1, condition 3; step C11-3).
 *
 * Asked of a chat whose turn is not running, a stop or pause is written onto
 * the run the chat's ended-run marker names, when that run registered background work and its
 * deadline has not passed: the run rule's background branch reads it and
 * refuses that work's next call. It goes in its own field
 * (`ending_detail.afterEndStops`), never `stopRequests`, so the turn's room
 * line, its `halted` reading and its ending stay as the turn left them, and no
 * receipt ever attaches to it.
 *
 * @module services/runs/turn-levels/after-end-stops
 */
import { eq, runBackgroundWork, type Db } from '@dorkos/db';
import { SESSIONS } from '../../../config/constants.js';
import type { RunStopRequest, RunStore } from '../run-store.js';

/**
 * Write a stop or pause onto the run the chat's ended-run marker names, for its
 * background work. Nothing is written when there is no marker, that run has not
 * ended, registered no background work, or its deadline has passed.
 *
 * @param db - The machine store.
 * @param store - The run record.
 * @param markerRunId - The run the chat's marker names in this process, if any.
 * @param request - Who asked, and through which door.
 * @returns Always `undefined`: no receipt is attached to such a request.
 */
export function writeAfterEndStop(
  db: Db,
  store: RunStore,
  markerRunId: string | undefined,
  request: Pick<RunStopRequest, 'by' | 'via'>
): undefined {
  if (markerRunId === undefined) return undefined;
  store.transaction(() => {
    const ended = store.get(markerRunId);
    if (!ended || ended.endedAt === null) return;
    const at = store.stamp();
    if (Date.parse(at) - Date.parse(ended.endedAt) > SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS)
      return;
    const work = db
      .select({ runId: runBackgroundWork.runId })
      .from(runBackgroundWork)
      .where(eq(runBackgroundWork.runId, ended.id))
      .get();
    if (!work) return;
    const afterEndStops = [
      ...(ended.endingDetail.afterEndStops ?? []),
      { at, via: request.via, ...(request.by !== undefined ? { by: request.by } : {}) },
    ];
    store.annotate(ended.id, { endingDetail: { ...ended.endingDetail, afterEndStops } });
  });
  return undefined;
}

/**
 * The run record's writer of a stop or pause asked after a chat's turn ended:
 * onto the run the chat's ended-run marker names, read from `endedRunOf`.
 *
 * @param db - The machine store.
 * @param store - The run record.
 * @param endedRunOf - The run a chat's ended-run marker names in this process, if wired.
 */
export function afterEndStopWriter(
  db: Db,
  store: RunStore,
  endedRunOf: ((chatKey: string) => string | undefined) | undefined
): (chatKey: string, request: Pick<RunStopRequest, 'by' | 'via'>) => undefined {
  return (chatKey, request) => writeAfterEndStop(db, store, endedRunOf?.(chatKey), request);
}
