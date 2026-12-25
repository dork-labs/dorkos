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
 * A chat whose turns run on another computer has no marker here, so there it
 * is written on every ended run of that chat such work may still go on for,
 * and the home is told, to end that work's rules copy too (W17, G13).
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
import { isRemoteRunOwner } from '../wire-receipts/remote-owner.js';

/** Told of a run on another computer whose background work a stop or pause ended. */
type AfterEndStopListener = (runId: string, why: 'stopped' | 'paused') => void;

let stopped: AfterEndStopListener | null = null;

/**
 * Install what ends a stopped run's background copy on another computer: a
 * home's startup does (W17). `null` withdraws it.
 *
 * @param listener - Told each run, once the stop written on it has committed.
 */
export function installAfterEndStop(listener: AfterEndStopListener | null): void {
  stopped = listener;
}

/**
 * Write a stop or pause onto the run the chat's ended-run marker names, and each
 * ended run of the chat on another computer, for their background work. Nothing
 * is written on a run that has not ended, registered no background work, or is
 * past its deadline.
 *
 * @param db - The machine store.
 * @param store - The run record.
 * @param chatKey - The chat's key.
 * @param markerRunId - The run the chat's marker names in this process, if any.
 * @param request - Who asked, and through which door.
 * @returns Always `undefined`: no receipt is attached to such a request.
 */
function writeAfterEndStop(
  db: Db,
  store: RunStore,
  chatKey: string,
  markerRunId: string | undefined,
  request: Pick<RunStopRequest, 'by' | 'via'>
): undefined {
  const elsewhere = new Set(
    store
      .listForChat(chatKey)
      .filter((run) => isRemoteRunOwner(run.ownerEpoch))
      .map((run) => run.id)
  );
  const runIds = new Set([...(markerRunId === undefined ? [] : [markerRunId]), ...elsewhere]);
  const wrote = store.transaction(() => [...runIds].filter(writeOn));
  const why = request.via === 'pause' ? 'paused' : 'stopped';
  for (const runId of wrote) if (elsewhere.has(runId)) stopped?.(runId, why);
  return undefined;

  /** Write it on one run, when its background work may still go on. */
  function writeOn(runId: string): boolean {
    const ended = store.get(runId);
    if (!ended || ended.endedAt === null) return false;
    const at = store.stamp();
    if (backgroundDeadlinePassed(Date.parse(ended.endedAt), Date.parse(at))) return false;
    const work = db
      .select({ runId: runBackgroundWork.runId })
      .from(runBackgroundWork)
      .where(eq(runBackgroundWork.runId, ended.id))
      .get();
    if (!work) return false;
    const afterEndStops = [
      ...(ended.endingDetail.afterEndStops ?? []),
      { at, via: request.via, ...(request.by !== undefined ? { by: request.by } : {}) },
    ];
    store.annotate(ended.id, { endingDetail: { ...ended.endingDetail, afterEndStops } });
    return true;
  }
}

/** The run record's reads and writes of its runs' background work. */
export interface BackgroundWorkOfRuns {
  /**
   * Write a stop or pause asked after a chat's turn ended onto the run the
   * chat's ended-run marker names, for its background work (C11-3), and onto
   * each such run of the chat on another computer (W17).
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
    stopEnded: (chatKey, request) =>
      writeAfterEndStop(db, store, chatKey, endedRunOf?.(chatKey), request),
    runOf: workRunOfChat(db, store, chatKeyOf),
  };
}
