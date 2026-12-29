/**
 * What becomes of a beat a restart cut short (spec `heartbeats` §3.2, §3.4).
 *
 * - **A report beat runs again.** It is recorded `skipped`, which the report
 *   clock still counts as owed (`report-clock.ts`), so it runs a few minutes
 *   after the restart with the same lines. Its cut turn is not carried on
 *   ({@link isReportBeatRun}): a carried-on turn is not a beat, so it could not
 *   hand the report over, and it could only send a second one some other way.
 * - **Never twice.** A report already in the outbox is delivered from there,
 *   so its beat counts as done.
 * - **Not for ever.** After {@link CUT_REPORTS_MAX} cuts in a row in a day the report waits for its next regular start.
 * - **Any other beat** is recorded `failed`: the next one sees the same changes.
 *
 * @module services/heartbeats/raises/cut-beat
 */
import {
  and,
  desc,
  eq,
  gt,
  heartbeatBeats,
  heartbeatOutbox,
  isNotNull,
  lte,
  type Db,
  type HeartbeatBeatRow,
} from '@dorkos/db';
import type { BeatOutcome } from '@dorkos/shared/heartbeat-schemas';
import type { TurnRun } from '../../runs/index.js';
import { REPORT_KEY_PREFIX } from './raise-store.js';

/** The most cuts in a row, in a day, before the report waits for its next start. */
const CUT_REPORTS_MAX = 3;

/** How far back cut report beats are counted. */
const CUT_WINDOW_MS = 24 * 60 * 60_000;

/** The record line of a report beat that runs again. Counted by {@link cutBeatEnd}. */
const REPORT_AGAIN_LINE = 'A restart stopped its report; it runs again in a few minutes.';

/** How a cut beat is recorded. */
interface CutBeatEnd {
  outcome: BeatOutcome;
  summary: string;
}

/**
 * How a beat a restart cut short is recorded.
 *
 * @param db - The database the beat rows are kept in.
 * @param beat - The beat.
 */
export function cutBeatEnd(
  db: Db,
  beat: Pick<HeartbeatBeatRow, 'id' | 'agentId' | 'startedAt' | 'kind'>
): CutBeatEnd {
  if (beat.kind !== 'report') {
    return {
      outcome: 'failed',
      summary: 'Interrupted by a restart; the next beat sees the same changes.',
    };
  }
  const handedOver = db
    .select({ id: heartbeatOutbox.id })
    .from(heartbeatOutbox)
    .where(
      and(
        eq(heartbeatOutbox.beatId, beat.id),
        eq(heartbeatOutbox.key, `${REPORT_KEY_PREFIX}${beat.id}`)
      )
    )
    .limit(1)
    .get();
  if (handedOver) return { outcome: 'worked', summary: 'Handed over its report before a restart.' };
  // The cuts in a row since a report last ran.
  const since = new Date(Date.parse(beat.startedAt) - CUT_WINDOW_MS).toISOString();
  const recent = db
    .select({ outcome: heartbeatBeats.outcome, summary: heartbeatBeats.summary })
    .from(heartbeatBeats)
    .where(
      and(
        eq(heartbeatBeats.agentId, beat.agentId),
        eq(heartbeatBeats.kind, 'report'),
        isNotNull(heartbeatBeats.outcome),
        gt(heartbeatBeats.startedAt, since)
      )
    )
    .orderBy(desc(heartbeatBeats.startedAt))
    .all();
  const ran = recent.findIndex((row) => row.outcome !== 'skipped');
  const inARow = (ran < 0 ? recent : recent.slice(0, ran)).filter(
    (row) => row.summary === REPORT_AGAIN_LINE
  );
  if (inARow.length + 1 >= CUT_REPORTS_MAX) {
    return {
      outcome: 'failed',
      summary: 'Restarts kept stopping its report; it waits for the next one.',
    };
  }
  return { outcome: 'skipped', summary: REPORT_AGAIN_LINE };
}

/**
 * Whether a run is a report beat's turn, which its heartbeat runs again after
 * a restart. An agent runs one beat at a time, so the beat behind a heartbeat's
 * run is the agent's latest one started by then.
 *
 * @param db - The database the beat rows are kept in.
 * @param run - The run.
 */
export function isReportBeatRun(
  db: Db,
  run: Pick<TurnRun, 'origin' | 'agentId' | 'createdAt'>
): boolean {
  if (run.origin?.kind !== 'heartbeat' || run.agentId === null) return false;
  const beat = db
    .select({ kind: heartbeatBeats.kind })
    .from(heartbeatBeats)
    .where(
      and(eq(heartbeatBeats.agentId, run.agentId), lte(heartbeatBeats.startedAt, run.createdAt))
    )
    .orderBy(desc(heartbeatBeats.startedAt))
    .limit(1)
    .get();
  return beat?.kind === 'report';
}
