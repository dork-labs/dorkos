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
 * It also holds the run record's one view of its runs' background work
 * ({@link BackgroundWorkOfRuns}): that stop, and which run of a chat registered
 * a background item, where a task stop goes (W9 part 2, `run-background-work.ts`).
 *
 * @module services/runs/turn-levels/after-end-stops
 */
import { eq, runBackgroundWork, type Db } from '@dorkos/db';
import { backgroundDeadlinePassed } from '../../../config/background-deadline.js';
import type { RunStopRequest, RunStore } from '../run-store.js';
import { workRunOfChat } from '../run-background-work.js';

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
function writeAfterEndStop(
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
    if (backgroundDeadlinePassed(Date.parse(ended.endedAt), Date.parse(at))) return;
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

/** The run record's reads and writes of its runs' background work. */
export interface BackgroundWorkOfRuns {
  /**
   * Write a stop or pause asked after a chat's turn ended onto the run the
   * chat's ended-run marker names, for its background work (C11-3).
   */
  stopEnded: (chatKey: string, request: Pick<RunStopRequest, 'by' | 'via'>) => undefined;
  /**
   * The run of a chat that registered a background item, the newest when more
   * than one did: where a task stop goes (W9 part 2). `undefined` for none.
   */
  runOf: (chatId: string, backgroundWorkId: string) => string | undefined;
}

/**
 * The run record's background work, over the machine store.
 *
 * @param db - The machine store.
 * @param store - The run record.
 * @param endedRunOf - The run a chat's ended-run marker names in this process, if wired.
 * @param chatKeyOf - A chat's key, from any id it answers to.
 */
export function backgroundWorkOf(
  db: Db,
  store: RunStore,
  endedRunOf: ((chatKey: string) => string | undefined) | undefined,
  chatKeyOf: (chatId: string) => string
): BackgroundWorkOfRuns {
  return {
    stopEnded: (chatKey, request) => writeAfterEndStop(db, store, endedRunOf?.(chatKey), request),
    runOf: workRunOfChat(db, store, chatKeyOf),
  };
}
