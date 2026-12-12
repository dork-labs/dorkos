/**
 * The level and marks each run's turn ended at, and the metering of its
 * helpers' calls after it (spec `computer-side-starts-alone` §5.1, conditions 2
 * and 5; step C11-3). Kept as columns of the run record (`frozen_level`,
 * `frozen_marks`, `frozen_at`, `background_calls`, `background_elapsed_ms`),
 * written only through the run store's `frozen` queries.
 *
 * Frozen once, when the run moves to `ended`, inside that move's transaction,
 * from the space side's own record of the turn's level (startup hands in the
 * reader: `RunBootOptions.turnLevelAtEnd`; {@link freezingAtEnd}). The frozen
 * marks are the union of the run's starting mark (`marks`, from its origin) and
 * the marks its turn ended with (carried in and picked up mid-turn). Nothing
 * changes either afterwards: no patch carries them (`run-rows.ts`
 * `patchColumns`). A run with either one NULL has no frozen level, and every
 * call from its helpers after it ended is refused: never decided at `marks`
 * alone or at the agent's level now.
 *
 * The metering is written by the space side from the audit records of the
 * helpers' calls themselves (`startup/agent-tool-reach/background-calls.ts`),
 * never from a count the computer or the helper reports.
 *
 * @module services/runs/turn-levels/run-turn-levels
 */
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
   * Count one background call, from its audit record: one more call, and the
   * elapsed time since the run ended, when this call came later than any before.
   *
   * @param runId - The run the record names.
   * @param at - When the record says the call happened, ISO 8601.
   * @returns Whether the run had a frozen level to count on.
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
 * Read the run's stored starting mark. An unreadable one throws, never reads as
 * none: the freeze is then skipped and the run's helpers are refused.
 */
function parseMarks(json: string | null): FrozenMarks {
  if (json === null) return {};
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('The run’s starting mark is unreadable.');
  }
  return mergeMarks(parsed as FrozenMarks, {});
}

/**
 * Freeze a run's level as its turn ended, once: a second end (a restart's
 * retirement of a run already ended) keeps the first. A run that never
 * started, or whose level nobody recorded, freezes nothing. The frozen marks
 * take in the run's starting mark, so a helper never runs without it.
 *
 * @param store - The run record.
 * @param run - The run, as stored after its move to `ended`.
 * @param frozen - The level and marks its turn ended at, when known.
 * @param at - When, ISO 8601.
 * @returns Whether it was written.
 */
function freeze(
  store: RunStore,
  run: TurnRun,
  frozen: FrozenTurnLevel | undefined,
  at: string
): boolean {
  if (run.startedAt === null || frozen === undefined) return false;
  const start = parseMarks(store.frozen.of(run.id)?.startMarks ?? null);
  return store.frozen.freeze(run.id, {
    level: JSON.stringify(levelOnly(frozen.level)),
    marks: JSON.stringify(mergeMarks(frozen.marks, start)),
    at,
  });
}

/**
 * The run record's `onEnded`: freeze the run's level, then go on to `then`. A
 * level that cannot be read or written is logged and never stops the ending
 * (this runs inside the move's transaction, where a throw would roll it back);
 * a run left unfrozen refuses its helpers.
 *
 * @param storeOf - The run record, read when a run ends.
 * @param now - The record's clock, epoch ms.
 * @param levelAtEnd - Reads what the run's turn ended at; absent freezes nothing.
 * @param then - What the ending does next.
 */
export function freezingAtEnd(
  storeOf: () => RunStore,
  now: () => number,
  levelAtEnd: ((run: TurnRun) => FrozenTurnLevel | undefined) | undefined,
  then: () => void
): (run: TurnRun) => void {
  return (run) => {
    try {
      freeze(storeOf(), run, levelAtEnd?.(run), new Date(now()).toISOString());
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
 * Open the frozen levels over the run record.
 *
 * @param store - The run record, for its frozen columns, its runs and its transaction.
 */
export function createRunTurnLevels(store: RunStore): RunTurnLevels {
  function of(runId: string): RunTurnLevel | undefined {
    const row = store.frozen.of(runId);
    // Either one missing is no frozen level: never `marks` alone, never the level now.
    if (!row || row.frozenLevel === null || row.frozenMarks === null) return undefined;
    return {
      runId,
      level: JSON.parse(row.frozenLevel) as FrozenLevel,
      marks: JSON.parse(row.frozenMarks) as FrozenMarks,
      frozenAt: row.frozenAt ?? '',
      backgroundCalls: row.backgroundCalls,
      backgroundElapsedMs: row.backgroundElapsedMs,
    };
  }

  return {
    of,
    countBackgroundCall(runId, at) {
      return store.transaction(() => {
        const run = store.get(runId);
        if (!run || !of(runId)) return false;
        const ended = run.endedAt === null ? Number.NaN : Date.parse(run.endedAt);
        const elapsed = Math.max(0, Date.parse(at) - ended);
        if (!Number.isFinite(elapsed)) {
          logger.warn('[runs] a background call could not be timed', { runId });
        }
        return store.frozen.countBackgroundCall(
          runId,
          Number.isFinite(elapsed) ? Math.trunc(elapsed) : undefined
        );
      });
    },
  };
}
