/**
 * Writes what a mark cost to the audit log (spec `fewer-asks` §5.2–§5.5, §8.3): a
 * `turn.mark_refused` row for each refusal, reroute or decline a mark caused, `turn.mark_card` rows
 * for each card a mark raised, asked and answered, and `turn.mark_pending_edit` rows for a memory
 * edit that waits for a clean turn, queued and then applied or dropped, and a
 * `turn.mark_spin_off_clear` row for each card asking to start a spin-off unmarked.
 * `core/turn-power/mark-record/mark-outcomes.ts` decides them and hands them here through its
 * sink, set at startup (`startup/records/record-ports.ts`).
 *
 * @module services/record/audit/mark-outcome-rows
 */
import type { MarkOutcomeRow } from '../../core/turn-power/mark-record/mark-outcomes.js';
import { currentAuditActor } from './audit-context.js';
import { auditTrail, recordAudit } from './audit-trail.js';
import { OWNER_READER } from './visibility.js';

/** The audit action a refusal, reroute or decline writes. */
const MARK_REFUSED_ACTION = 'turn.mark_refused';

/** The audit action a mark-caused card writes, when asked and when answered. */
const MARK_CARD_ACTION = 'turn.mark_card';

/** The audit action a pending memory edit writes, when queued and when applied or dropped. */
const MARK_PENDING_EDIT_ACTION = 'turn.mark_pending_edit';

/** The audit action a card asking to start a spin-off unmarked writes, once its start is known. */
const MARK_SPIN_OFF_CLEAR_ACTION = 'turn.mark_spin_off_clear';

/** The audit action that keeps a cleared spin-off cleared under the id it was renamed to. */
const MARK_SPIN_OFF_CLEAR_RENAMED_ACTION = 'turn.mark_spin_off_clear_renamed';

/** How each spin-off card outcome reads to a person. */
const SPIN_OFF_CLEAR_WORDS = {
  cleared: 'A person said yes, so a new chat starts without its starting chat’s limits.',
  denied: 'A person said no, so a new chat starts with its starting chat’s limits.',
  'no-answer': 'Nobody answered in time, so a new chat starts with its starting chat’s limits.',
  voided: 'The new chat changed after the yes, so it starts with its starting chat’s limits.',
  'not-started': 'The new chat did not start.',
} as const;

/** How each refusal outcome reads to a person. */
const REFUSAL_WORDS = {
  refused: 'refused',
  rerouted: 'sent elsewhere',
  declined: 'declined',
} as const;

/** How each card outcome reads to a person. */
const CARD_WORDS = {
  asked: 'asked a person about',
  'card-granted': 'had a yes for',
  'card-denied': 'had a no for',
  'card-expired': 'got no answer about',
} as const;

/** How each pending edit outcome reads to a person. */
const PENDING_EDIT_WORDS = {
  queued: "A marked turn's memory edit is waiting for a clean turn",
  applied: "A clean turn applied a marked turn's memory edit",
  dropped: "A marked turn's memory edit was dropped",
} as const;

/** The row's `change` entry, `outcome` and summary, by its kind. */
function rowShape(row: MarkOutcomeRow): {
  action: string;
  outcome: 'ok' | 'refused';
  change: { field: string; after: Record<string, unknown> };
  links: Record<string, unknown>;
  summary: string;
} {
  const turn = { turnId: row.turnId, action: row.action };
  switch (row.kind) {
    case 'card':
      return {
        action: MARK_CARD_ACTION,
        outcome: 'ok',
        change: {
          field: 'markCard',
          after: {
            ...turn,
            outcome: row.outcome,
            ...(row.sameSourceDecline ? { sameSourceDecline: row.sameSourceDecline } : {}),
          },
        },
        links: { markEvents: row.markEvents, approvalId: row.approvalId },
        summary: `A marked turn ${CARD_WORDS[row.outcome]} ${row.action}.`,
      };
    case 'pending-edit':
      return {
        action: MARK_PENDING_EDIT_ACTION,
        outcome: 'ok',
        change: {
          field: 'markPendingEdit',
          after: { ...turn, outcome: row.outcome, ...(row.reason ? { reason: row.reason } : {}) },
        },
        links: { markEvents: row.markEvents, pendingEdit: row.pendingEdit },
        summary: `${PENDING_EDIT_WORDS[row.outcome]}: ${row.action}.`,
      };
    case 'spin-off-clear':
      return {
        action: MARK_SPIN_OFF_CLEAR_ACTION,
        outcome: 'ok',
        change: { field: 'markSpinOffClear', after: { ...turn, outcome: row.outcome } },
        links: { markEvents: row.markEvents, approvalId: row.approvalId },
        summary: SPIN_OFF_CLEAR_WORDS[row.outcome],
      };
    default:
      return {
        action: MARK_REFUSED_ACTION,
        outcome: 'refused',
        change: { field: 'markRefusal', after: { ...turn, gate: row.gate, outcome: row.outcome } },
        links: { markEvents: row.markEvents },
        summary: `A marked turn was ${REFUSAL_WORDS[row.outcome]}: ${row.action}.`,
      };
  }
}

/**
 * Write one row about what a mark cost, by the agent the turn acts as, else whoever the current
 * scope names.
 *
 * @param row - The row the mark record built.
 */
export function writeMarkOutcomeRow(row: MarkOutcomeRow): void {
  const trail = auditTrail();
  if (!trail) return;
  const scope = currentAuditActor();
  const actor = row.agentPath
    ? trail.accounts.agentAtHome(row.agentPath)
    : (scope?.actor ?? trail.accounts.unidentified('A turn DorkOS could not place'));
  const shape = rowShape(row);
  recordAudit({
    ...(actor ? { actor } : {}),
    source: {
      surface: scope?.surface ?? 'system',
      ...(row.sessionId ? { sessionId: row.sessionId } : {}),
    },
    action: shape.action,
    operation: 'execute',
    target: { type: 'turn', id: row.turnId ?? row.sessionId ?? 'unknown' },
    outcome: shape.outcome,
    change: [shape.change],
    links: shape.links,
    summary: shape.summary,
  });
}

/**
 * Whether a card's row says this chat started cleared of its launcher's carried mark, or a rename
 * row says it is such a chat under a new id: the durable record a restart keeps (`chat-outside-words.ts`, `clearedReadOwed`). `'unreadable'` with no
 * audit log or when it cannot be read, which is not known clean.
 *
 * @param sessionId - The chat, by the id its card's row was written under.
 */
export function spinOffStartedCleared(sessionId: string): boolean | 'unreadable' {
  const trail = auditTrail();
  if (!trail) return 'unreadable';
  try {
    const page = trail.log.query(
      { action: MARK_SPIN_OFF_CLEAR_ACTION, sessionId, limit: 100 },
      OWNER_READER
    );
    return page.events.some(
      (event) =>
        event.action === MARK_SPIN_OFF_CLEAR_RENAMED_ACTION ||
        (event.action === MARK_SPIN_OFF_CLEAR_ACTION &&
          event.change?.some(
            (entry) =>
              entry.field === 'markSpinOffClear' &&
              (entry.after as { outcome?: unknown } | undefined)?.outcome === 'cleared'
          ))
    );
  } catch {
    return 'unreadable';
  }
}

/**
 * Write down that a cleared spin-off now goes by a new id (a runtime renamed it), under that id,
 * so a restart still reads it as cleared (Security M1). Names the two ids, nothing else.
 *
 * @param from - The id it went by.
 * @param to - The id it goes by now.
 */
export function writeSpinOffClearRenamed(from: string, to: string): void {
  recordAudit({
    source: { surface: 'system', sessionId: to },
    action: MARK_SPIN_OFF_CLEAR_RENAMED_ACTION,
    operation: 'modify',
    target: { type: 'session', id: to },
    outcome: 'ok',
    change: [{ field: 'markSpinOffClearRenamed', before: from, after: to }],
    summary: 'A chat that started without the outside-text mark now goes by a new id.',
  });
}
