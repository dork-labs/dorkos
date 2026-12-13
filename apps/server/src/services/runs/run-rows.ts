/**
 * How a stored run row becomes a {@link TurnRun} and a {@link RunPatch}
 * becomes columns: the run store's row mapping, kept beside it so the store
 * itself stays about the record's rules (spec `turns-survive-restarts` §4.2:
 * the store answers in the port's types, never in Drizzle rows).
 *
 * @module services/runs/run-rows
 */
import type { TurnRunRow } from '@dorkos/db';
import {
  originCarriesOutsideWords,
  TurnOriginSchema,
  type TurnOrigin,
} from '@dorkos/shared/turn-port';
import type { LostBackgroundWork, RunEndingDetail, RunPatch, TurnRun } from './run-types.js';
import { seatOfRow, type RunSeatColumns } from './seat/run-seat.js';

export { seatColumnsAt } from './seat/run-seat.js';

/** The `marks` a run starts with, stored as JSON. */
const OUTSIDER_MARKS = JSON.stringify({ outsider: true });

/**
 * The `marks` column for a new run: the outside mark when its origin carries
 * outside words, else none (spec `one-wake-and-watchers` §6.4). Saved in the
 * run's own insert, so the space side is the source of a turn's starting marks.
 *
 * @param origin - The run's origin; none when the runtime opened the turn.
 */
export function marksColumn(origin: TurnOrigin | null): string | null {
  return origin && originCarriesOutsideWords(origin) ? OUTSIDER_MARKS : null;
}

/**
 * Whether an error is SQLite refusing a unique index, through any wrapper
 * Drizzle adds around it.
 *
 * @param error - What was thrown.
 */
export function isUniqueViolation(error: unknown): boolean {
  for (let e: unknown = error; e instanceof Error; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/.test(e.message)) {
      return true;
    }
  }
  return false;
}

/** Read a stored origin, degrading an unreadable one to "not recorded". */
function parseOrigin(json: string | null): TurnOrigin | null {
  if (json === null) return null;
  try {
    const parsed = TurnOriginSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Read a stored `ending_detail`, degrading an unreadable one to empty. */
function parseDetail(json: string | null): RunEndingDetail {
  if (json === null) return {};
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed !== null && typeof parsed === 'object' ? (parsed as RunEndingDetail) : {};
  } catch {
    return {};
  }
}

/** Read stored launch warnings, degrading an unreadable value to none. */
function parseWarnings(json: string | null): TurnRun['warnings'] {
  if (json === null) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as TurnRun['warnings']) : [];
  } catch {
    return [];
  }
}

/** Read stored lost background work, degrading an unreadable value to none. */
function parseLost(json: string | null): LostBackgroundWork[] {
  if (json === null) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as LostBackgroundWork[]) : [];
  } catch {
    return [];
  }
}

/**
 * A stored row as the store answers it.
 *
 * @param row - The row.
 */
export function toRun(row: TurnRunRow): TurnRun {
  return {
    id: row.id,
    sessionId: row.sessionId,
    chatSeq: row.chatSeq,
    chainId: row.chainId,
    agentId: row.agentId,
    folderAgentId: row.folderAgentId,
    askedByRef: row.askedByRef,
    origin: parseOrigin(row.originJson),
    openedBy: row.openedBy,
    status: row.status,
    waitReason: row.waitReason,
    attempt: row.attempt,
    attemptReason: row.attemptReason,
    continuesRunId: row.continuesRunId,
    queueMessageId: row.queueMessageId,
    sourceRef: row.sourceRef,
    agentPlace: row.agentPlace,
    notAfter: row.notAfter,
    warnings: parseWarnings(row.warningsJson),
    runtime: row.runtime,
    accountRef: row.accountRef,
    runtimeTurnRef: row.runtimeTurnRef,
    ownerEpoch: row.ownerEpoch,
    leaseUntil: row.leaseUntil,
    waitingOnPerson: row.waitingOnPerson,
    ending: row.ending,
    endingDetail: parseDetail(row.endingDetail),
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    deliveredAt: row.deliveredAt,
    endedAt: row.endedAt,
    recoveryDecidedAt: row.recoveryDecidedAt,
    startKey: row.startKey,
    lostBackground: parseLost(row.lostBackgroundJson),
    settledAt: row.settledAt,
    seat: seatOfRow(row),
  };
}

/** The frozen columns, which no patch may carry. */
type FrozenPatchColumns = Pick<
  TurnRunRow,
  'frozenLevel' | 'frozenMarks' | 'frozenAt' | 'backgroundCalls' | 'backgroundElapsedMs'
>;

/**
 * The column values a {@link RunPatch} writes.
 *
 * @param patch - The patch.
 */
export function patchColumns(patch: RunPatch): Partial<TurnRunRow> {
  // Written once and never by a patch (C11-3): the seat at insert (`seat/run-seat.ts`), the
  // frozen level and marks at the run's end, and the helpers' metering by its own counter.
  const {
    endingDetail,
    seatRoomId: _room,
    seatAuthorId: _author,
    frozenLevel: _level,
    frozenMarks: _marks,
    frozenAt: _at,
    backgroundCalls: _calls,
    backgroundElapsedMs: _elapsed,
    marks,
    ...rest
  } = patch as RunPatch & Partial<RunSeatColumns & FrozenPatchColumns>;
  return {
    ...rest,
    // O7a's starting mark is only ever added (a corrected origin's), never cleared by a patch.
    ...(marks ? { marks } : {}),
    ...(endingDetail !== undefined
      ? { endingDetail: Object.keys(endingDetail).length > 0 ? JSON.stringify(endingDetail) : null }
      : {}),
  };
}
