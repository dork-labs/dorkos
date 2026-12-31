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

/**
 * The row's sentence: what the turn's memory held that a person may care about,
 * nothing when it held none, and plainly when a count could not be read.
 *
 * @param notes - Memory lines stamped as outside words.
 * @param edits - Memory edits waiting on a decision.
 */
function summaryOf(notes: number | null, edits: number | null): string {
  const held = [
    ...(notes ? [`${notes} memory ${notes === 1 ? 'note' : 'notes'} DorkOS can’t vouch for`] : []),
    ...(edits ? [`${edits} memory ${edits === 1 ? 'edit' : 'edits'} waiting`] : []),
  ];
  const started =
    held.length > 0 ? `Started a turn with ${held.join(' and ')}.` : 'Started a turn.';
  return notes === null || edits === null
    ? `${started} Some of its memory couldn’t be counted.`
    : started;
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
    summary: summaryOf(after.stampedLines, after.pendingEdits),
  })?.id;
}
