/**
 * What holds a run on another computer, kept on its row (spec
 * `space-computer-contract` §6.5; step W17): the bound its start named and
 * whether anyone can answer a card in it (`permission_ceiling`), and every
 * mark it carried in beside its origin's (`marks`, only ever added to). Kept
 * when the run is first sent, so a rules copy the home signs again after its
 * own restart is built from these and is never looser than the one it
 * replaces.
 *
 * @module services/runs/remote-runs/run-bounds
 */
import type { TeammateOrigin, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { mergeTeammateOrigins } from '@dorkos/shared/permission-semantics';
import type { RunStore, TurnRun } from '../run-store.js';

/** The run store's own column reads and writes (`RunStore.frozen`). */
type FrozenRunQueries = RunStore['frozen'];

/** The run store's own columns a remote run's bounds are kept in. */
type BoundsColumns = Pick<FrozenRunQueries, 'remoteOf' | 'keepBounds' | 'setMarks'>;

/** A turn's marks as a run stores them: the outsider mark, and the teammates it read. */
export interface StoredMarks {
  outsider?: true;
  teammate?: readonly TeammateOrigin[];
}

/** What a run's start held it to, beside its marks. */
export interface RunBounds {
  readonly permissionCeiling?: TurnPermissionCeiling;
  /** The level the start itself named, beside its bound. */
  readonly sendMode?: string;
  readonly unattended?: true;
}

/**
 * Stored marks, read; unreadable ones carry the outsider mark, never none.
 *
 * @param json - The stored JSON, or NULL.
 */
export function storedMarks(json: string | null): StoredMarks {
  if (json === null) return {};
  try {
    const value = JSON.parse(json) as { outsider?: unknown; teammate?: unknown };
    const teammate = Array.isArray(value.teammate)
      ? value.teammate
          .filter(
            (o): o is TeammateOrigin =>
              typeof o?.roomId === 'string' && typeof o?.authorId === 'string'
          )
          .map((o) => ({ roomId: o.roomId, authorId: o.authorId }))
      : undefined;
    return {
      ...(value.outsider === true ? { outsider: true as const } : {}),
      ...(teammate !== undefined && teammate.length > 0 ? { teammate } : {}),
    };
  } catch {
    return { outsider: true };
  }
}

/**
 * Both sets of marks together: the outsider mark if either has it, every teammate once.
 *
 * @param a - One set.
 * @param b - The other.
 */
export function unionMarks(a: StoredMarks, b: StoredMarks): StoredMarks {
  const teammate = mergeTeammateOrigins(a.teammate, b.teammate);
  return {
    ...(a.outsider || b.outsider ? { outsider: true as const } : {}),
    ...(teammate !== undefined ? { teammate } : {}),
  };
}

/**
 * Keep what holds a run when it is first sent: its bounds once, and the marks
 * it carried added to its own.
 *
 * @param columns - The run store's own columns.
 * @param runId - The run.
 * @param bounds - Its start's bound, and whether anyone can answer a card in it.
 * @param marks - The marks it carries beside its bound.
 */
export function keepRunBounds(
  columns: BoundsColumns,
  runId: string,
  bounds: RunBounds,
  marks: StoredMarks
): void {
  columns.keepBounds(runId, JSON.stringify(bounds));
  const row = columns.remoteOf(runId);
  if (!row) return;
  const merged = unionMarks(storedMarks(row.marks), marks);
  if (merged.outsider || merged.teammate) columns.setMarks(runId, JSON.stringify(merged));
}

/**
 * What holds a run, as kept: its bounds and its marks, raises included. A run
 * whose bounds were never kept, or cannot be read, reads as `undefined`, so a
 * caller signs nothing from it.
 *
 * @param columns - The run store's own columns.
 * @param runId - The run.
 */
export function runBoundsOf(
  columns: Pick<FrozenRunQueries, 'remoteOf'>,
  runId: string
): { bounds: RunBounds; marks: StoredMarks } | undefined {
  const row = columns.remoteOf(runId);
  if (!row || row.bounds === null) return undefined;
  try {
    const bounds = JSON.parse(row.bounds) as RunBounds;
    return { bounds, marks: storedMarks(row.marks) };
  } catch {
    return undefined;
  }
}

/**
 * The marks a run's row carries now, raises included, or `undefined` for no such run.
 *
 * @param columns - The run store's own columns.
 * @param runId - The run.
 */
export function runMarksOf(
  columns: Pick<FrozenRunQueries, 'remoteOf'>,
  runId: string
): StoredMarks | undefined {
  const row = columns.remoteOf(runId);
  return row ? storedMarks(row.marks) : undefined;
}

/**
 * Whether a run may have been sent: it has an owner, or kept what a send
 * writes (its bounds, a signed rules copy) after it went back in line.
 *
 * @param columns - The run store's own columns.
 * @param run - The run.
 */
export function maybeSent(
  columns: Pick<FrozenRunQueries, 'remoteOf'>,
  run: Pick<TurnRun, 'id' | 'ownerEpoch'>
): boolean {
  if (run.ownerEpoch !== null) return true;
  const row = columns.remoteOf(run.id);
  return row === undefined || row.bounds !== null || row.rulesVersion > 0;
}
