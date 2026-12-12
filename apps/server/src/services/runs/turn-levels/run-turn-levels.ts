/**
 * The level and marks each run's turn ended at, and the metering of its
 * background work (spec `computer-side-starts-alone` §5.1, conditions 2 and
 * 5; step C11-3).
 *
 * A row is frozen once, when the run moves to `ended`, inside that move's
 * transaction, from the space side's own record of the turn's level (startup
 * hands in the reader: `RunBootOptions.turnLevelAtEnd`; {@link freezingAtEnd}). A turn with no
 * recorded level freezes nothing, so its background work has no level to be
 * decided at and every call from it is refused. Afterwards a row only
 * tightens: marks a background call picks up are added, never taken away, and
 * the level is never rewritten.
 *
 * The metering (`background_calls`, `background_elapsed_ms`) is written by the
 * space side from the audit records of the background calls themselves
 * (`startup/agent-tool-reach/background-calls.ts`), never from a count the
 * computer or the helper reports.
 *
 * Only this file reads or writes `run_turn_levels`.
 *
 * @module services/runs/turn-levels/run-turn-levels
 */
import { eq, runTurnLevels, sql, type Db } from '@dorkos/db';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { mergeTeammateOrigins } from '@dorkos/shared/permission-semantics';
import { logger } from '../../../lib/logger.js';
import type { RunStore, TurnRun } from '../run-store.js';

/** A turn's power without its marks. */
export type FrozenLevel = Pick<TurnPermissionLevel, 'asks' | 'reach' | 'auto'>;

/** A turn's marks: the mark fields of its level, and nothing else. */
export type FrozenMarks = Pick<TurnPermissionLevel, 'outsider' | 'teammate'>;

/** What a turn ended at, as the space side recorded it. */
export interface FrozenTurnLevel {
  /** Its level. */
  readonly level: FrozenLevel;
  /** Its marks. */
  readonly marks: FrozenMarks;
}

/** One run's frozen level, its marks since, and its background work's metering. */
export interface RunTurnLevel extends FrozenTurnLevel {
  /** The run. */
  readonly runId: string;
  /** When it was frozen, ISO 8601. */
  readonly frozenAt: string;
  /** How many DorkOS tool calls its background work made after it ended. */
  readonly backgroundCalls: number;
  /** How long after it ended its latest background call came, in ms. */
  readonly backgroundElapsedMs: number;
}

/** Reads and writes each run's frozen level. */
export interface RunTurnLevels {
  /**
   * A run's frozen level, or `undefined` when it has none.
   *
   * @param runId - The run.
   */
  of(runId: string): RunTurnLevel | undefined;
  /**
   * Add marks a background call picked up to the run's row. Marks only add up.
   *
   * @param runId - The run.
   * @param marks - The marks the call's turn carries now.
   */
  addMarks(runId: string, marks: FrozenMarks): void;
  /**
   * Count one background call, from its audit record: one more call, and the
   * elapsed time since the run ended, when this call came later than any before.
   *
   * @param runId - The run the record names.
   * @param at - When the record says the call happened, ISO 8601.
   * @returns Whether the run had a row to count on.
   */
  countBackgroundCall(runId: string, at: string): boolean;
}

/** Both sets of marks together: the outsider mark if either has it, every teammate origin once. */
function mergeMarks(a: FrozenMarks, b: FrozenMarks): FrozenMarks {
  const teammate = mergeTeammateOrigins(a.teammate, b.teammate);
  return {
    ...(a.outsider || b.outsider ? { outsider: true as const } : {}),
    ...(teammate !== undefined ? { teammate } : {}),
  };
}

/** Only a level's power, never a mark that rode on it. */
function levelOnly(level: FrozenLevel): FrozenLevel {
  return { asks: level.asks, reach: level.reach, ...(level.auto ? { auto: true as const } : {}) };
}

/**
 * Freeze a run's level as its turn ended, once: a second end (a restart's
 * retirement of a run already ended) keeps the first. A run that never
 * started, or whose level nobody recorded, freezes nothing.
 *
 * @param db - The machine store.
 * @param run - The run, as stored after its move to `ended`.
 * @param frozen - The level and marks its turn ended at, when known.
 * @param at - When, ISO 8601.
 * @returns Whether a row was written.
 */
function freeze(db: Db, run: TurnRun, frozen: FrozenTurnLevel | undefined, at: string): boolean {
  if (run.startedAt === null || frozen === undefined) return false;
  const written = db
    .insert(runTurnLevels)
    .values({
      runId: run.id,
      levelJson: JSON.stringify(levelOnly(frozen.level)),
      marksJson: JSON.stringify(mergeMarks(frozen.marks, {})),
      frozenAt: at,
    })
    .onConflictDoNothing()
    .run();
  return written.changes > 0;
}

/**
 * The run record's `onEnded`: freeze the run's level, then go on to `then`. A
 * level that cannot be read or written is logged and never stops the ending
 * (this runs inside the move's transaction, where a throw would roll it back).
 *
 * @param db - The machine store.
 * @param now - The record's clock, epoch ms.
 * @param levelAtEnd - Reads what the run's turn ended at; absent freezes nothing.
 * @param then - What the ending does next.
 */
export function freezingAtEnd(
  db: Db,
  now: () => number,
  levelAtEnd: ((run: TurnRun) => FrozenTurnLevel | undefined) | undefined,
  then: () => void
): (run: TurnRun) => void {
  return (run) => {
    try {
      freeze(db, run, levelAtEnd?.(run), new Date(now()).toISOString());
    } catch (err) {
      logger.warn('[runs] could not freeze a run’s level', {
        runId: run.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    then();
  };
}

/**
 * Open the frozen levels over the machine store.
 *
 * @param db - The machine store.
 * @param store - The run record, for its runs, its clock and its transaction.
 */
export function createRunTurnLevels(db: Db, store: RunStore): RunTurnLevels {
  function of(runId: string): RunTurnLevel | undefined {
    const row = db.select().from(runTurnLevels).where(eq(runTurnLevels.runId, runId)).get();
    if (!row) return undefined;
    return {
      runId: row.runId,
      level: JSON.parse(row.levelJson) as FrozenLevel,
      marks: JSON.parse(row.marksJson) as FrozenMarks,
      frozenAt: row.frozenAt,
      backgroundCalls: row.backgroundCalls,
      backgroundElapsedMs: row.backgroundElapsedMs,
    };
  }

  return {
    of,
    addMarks(runId, marks) {
      store.transaction(() => {
        const row = of(runId);
        if (!row) return;
        const merged = JSON.stringify(mergeMarks(row.marks, marks));
        if (merged === JSON.stringify(row.marks)) return;
        db.update(runTurnLevels)
          .set({ marksJson: merged })
          .where(eq(runTurnLevels.runId, runId))
          .run();
      });
    },
    countBackgroundCall(runId, at) {
      return store.transaction(() => {
        const run = store.get(runId);
        if (!run || !of(runId)) return false;
        const ended = run.endedAt === null ? Number.NaN : Date.parse(run.endedAt);
        const elapsed = Math.max(0, Date.parse(at) - ended);
        if (!Number.isFinite(elapsed)) {
          logger.warn('[runs] a background call could not be timed', { runId });
        }
        db.update(runTurnLevels)
          .set({
            backgroundCalls: sql`${runTurnLevels.backgroundCalls} + 1`,
            ...(Number.isFinite(elapsed)
              ? {
                  backgroundElapsedMs: sql`max(${runTurnLevels.backgroundElapsedMs}, ${Math.trunc(elapsed)})`,
                }
              : {}),
          })
          .where(eq(runTurnLevels.runId, runId))
          .run();
        return true;
      });
    },
  };
}
