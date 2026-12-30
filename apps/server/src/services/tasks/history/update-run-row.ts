/**
 * The run row's one write shape, including the durable permission cap.
 * @module services/tasks/history/update-run-row
 */
import { eq } from 'drizzle-orm';
import { pulseRuns, type Db } from '@dorkos/db';
import type { TaskRun, TaskRunStatus, TaskRunOutcome } from '@dorkos/shared/types';
import { RUN_LINE } from '@dorkos/shared/schedule-notice-copy';
import { logger } from '../../../lib/logger.js';
import { isTerminalRunStatus } from '../lifecycle/run-statuses.js';
import { refusedToolsColumnOf, type RunCap, type RunCapFile } from './run-cap-column.js';

/** The status and line a run is ended with when nothing is left to read its turn. */
export interface RunEndingFields {
  status: Extract<TaskRunStatus, 'completed' | 'failed' | 'cancelled' | 'skipped'>;
  /** The line a person reads, or `null` for none. */
  error: string | null;
}

/** A run a restart interrupted. The notice reads this opening back as "DorkOS restarted" (DOR-4121). */
export const INTERRUPTED_BY_RESTART: RunEndingFields = {
  status: 'failed',
  error: RUN_LINE.serverRestart,
};

/** Fields that can be updated on a run. */
export interface RunUpdate {
  status?: TaskRunStatus;
  finishedAt?: string;
  durationMs?: number;
  outputSummary?: string;
  error?: string;
  sessionId?: string;
  /**
   * The tools this run was refused for want of somebody to approve them, in
   * the order they were first refused. Omitted leaves the stored list alone;
   * `[]` is a real answer and clears it.
   */
  refusedTools?: string[];
  /** The run runs capped, because its SKILL file changed (DOR-3703, M4). Never unset. */
  cappedAt?: RunCap;
  /** The file that capped it and its two hashes (DOR-5060). Never unset. */
  cappedFile?: RunCapFile;
  /** The run's sticky task started over, as its agent moved to another computer. Never unset. */
  startedOver?: true;
  /** How much a `needs_attention` run got done (DOR-3123). */
  outcome?: TaskRunOutcome;
}

/**
 * Write fields already guarded by TaskStore's terminal-state rule. A write that
 * ends the run lets `ending` write beside it, in one transaction, so a restart
 * can't keep one without the other (DOR-4545). An `ending` that throws is undone
 * and logged alone: it never costs the run its ending.
 *
 * @param db - The machine store.
 * @param id - The run.
 * @param existing - The run as stored.
 * @param update - What to write.
 * @param ending - Writes that belong with the run's ending.
 */
export function updateRunRow(
  db: Db,
  id: string,
  existing: TaskRun,
  update: RunUpdate,
  ending?: () => void
): void {
  if (!ending || !update.status || !isTerminalRunStatus(update.status)) {
    writeRow(db, id, existing, update);
    return;
  }
  db.transaction(() => {
    writeRow(db, id, existing, update);
    try {
      db.transaction(() => ending());
    } catch (err) {
      logger.warn('[tasks] what follows a run’s ending was not saved', {
        runId: id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

function writeRow(db: Db, id: string, existing: TaskRun, update: RunUpdate): void {
  db.update(pulseRuns)
    .set({
      status: update.status ?? existing.status,
      finishedAt: update.finishedAt ?? existing.finishedAt,
      durationMs: update.durationMs ?? existing.durationMs,
      output: update.outputSummary ?? existing.outputSummary,
      error: update.error ?? existing.error,
      sessionId: update.sessionId ?? existing.sessionId,
      // Serialized here rather than by the caller, so the one shape this
      // column holds is decided in one place (`run-cap-column.ts`). An absent
      // list leaves the stored value alone, as every field above does, and a
      // run's cap, once set, stays (DOR-3703, M4).
      refusedTools: refusedToolsColumnOf(
        update.refusedTools ?? existing.refusedTools,
        update.cappedAt ?? existing.cappedAt,
        update.cappedFile ?? existing.cappedFile,
        update.startedOver ?? existing.startedOver
      ),
      outcome: update.outcome ?? existing.outcome,
    })
    .where(eq(pulseRuns.id, id))
    .run();
}
