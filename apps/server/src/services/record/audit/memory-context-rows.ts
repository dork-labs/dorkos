/**
 * Writes one `turn.memory_context` row per turn start (spec `fewer-asks` W4): how many of the
 * agent's memory lines were stamped as outside words, and how many pending edits waited, when the
 * turn began. Counts only, never a note's text. The mark record hands each turn's start to the sink
 * set at startup (`startup/records/record-ports.ts`), which reads the counts and calls this.
 *
 * @module services/record/audit/memory-context-rows
 */
import type { TurnStarted } from '../../core/turn-power/mark-record/mark-record.js';
import { currentAuditActor } from './audit-context.js';
import { auditTrail, recordAudit } from './audit-trail.js';

/** The audit action every turn start writes. */
const MEMORY_CONTEXT_ACTION = 'turn.memory_context';

/** The two counts a row holds; each `null` when it could not be read. */
export interface MemoryContextRowCounts {
  stampedLines: number | null;
  pendingEdits: number | null;
}

/** A count as a row may hold it: a whole number, or `null`. */
function countOf(value: number | null): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/** One count as a person reads it. */
function words(value: number | null, one: string, many: string): string {
  return value === null ? `an unknown number of ${many}` : `${value} ${value === 1 ? one : many}`;
}

/**
 * Write one `turn.memory_context` row, by the agent whose home the turn stands in.
 *
 * @param turn - The turn that started.
 * @param counts - What its memory context held.
 * @param home - The agent home the counts were read from, or `null` for a turn outside any, so
 *   the row names the same agent whose memory it counted.
 * @returns The stored row's id, or `undefined` when none was stored.
 */
export function writeMemoryContextRow(
  turn: TurnStarted,
  counts: MemoryContextRowCounts,
  home: string | null
): string | undefined {
  const trail = auditTrail();
  if (!trail) return undefined;
  const scope = currentAuditActor();
  const actor = home
    ? trail.accounts.agentAtHome(home)
    : trail.accounts.unidentified("A runtime session outside any agent's home");
  const after = {
    turnId: turn.turnId,
    // When the turn started, not when this row was written: the counts are read after.
    startedAt: turn.startedAt,
    stampedLines: countOf(counts.stampedLines),
    pendingEdits: countOf(counts.pendingEdits),
  };
  return recordAudit({
    ...(actor ? { actor } : {}),
    source: {
      surface: scope?.surface ?? 'system',
      sessionId: turn.sessionId,
      ...(turn.turnId ? { turnId: turn.turnId } : {}),
    },
    action: MEMORY_CONTEXT_ACTION,
    operation: 'access',
    target: { type: 'turn', id: turn.turnId ?? turn.sessionId },
    outcome: 'ok',
    change: [{ field: 'memoryContext', after }],
    summary:
      `A turn started with ${words(after.stampedLines, 'memory line', 'memory lines')} stamped as ` +
      `outside words and ${words(after.pendingEdits, 'pending edit', 'pending edits')}.`,
  })?.id;
}
