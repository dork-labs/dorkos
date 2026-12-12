import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { turnRuns } from './turn-runs.js';

/**
 * The level and marks each run's turn ended at, frozen when the run ended
 * (spec `computer-side-starts-alone` §5.1, condition 2; step C11-3).
 *
 * Background work a turn started may call DorkOS tools after the turn ends.
 * Such a call is decided at the level and marks the turn ended at, or
 * stricter, never at a later turn's. The space side writes one row per run,
 * once, in the transaction that moves the run to `ended`, from its own record
 * of the turn's level (never from anything the computer reports). Marks a
 * background call picks up are added to `marks_json`; nothing here is ever
 * loosened. A run with no row has no frozen level, and every call from its
 * background work is refused.
 *
 * `background_calls` and `background_elapsed_ms` are the run's metering of
 * that work, written by the space side from the audit records of its calls:
 * how many there were, and how long after the run ended the latest one came.
 *
 * Only `apps/server/src/services/runs/turn-levels/run-turn-levels.ts` reads or writes this
 * table.
 */
export const runTurnLevels = sqliteTable('run_turn_levels', {
  /** The run, `turn_runs.id`. */
  runId: text('run_id')
    .primaryKey()
    .references(() => turnRuns.id, { onDelete: 'cascade' }),
  /** The turn's level as it ended (`TurnPermissionLevel` without its marks), JSON. */
  levelJson: text('level_json').notNull(),
  /** The turn's marks as it ended, plus any a background call picked up since (`TurnMarks`), JSON. */
  marksJson: text('marks_json').notNull(),
  /** When the space side froze it, ISO 8601. */
  frozenAt: text('frozen_at').notNull(),
  /** How many DorkOS tool calls the run's background work made after the run ended. */
  backgroundCalls: integer('background_calls').notNull().default(0),
  /** How long after the run ended its latest background call came, in ms. */
  backgroundElapsedMs: integer('background_elapsed_ms').notNull().default(0),
});
