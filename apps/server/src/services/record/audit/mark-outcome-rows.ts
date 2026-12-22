/**
 * Writes what a mark cost to the audit log (spec `fewer-asks` §5.2–§5.5): a `turn.mark_refused`
 * row for each refusal, reroute or decline a mark caused, and `turn.mark_card` rows for each card a
 * mark raised, asked and answered. `core/turn-power/mark-record/mark-outcomes.ts` decides them and
 * hands them here through its sink, set at startup (`startup/records/record-ports.ts`).
 *
 * @module services/record/audit/mark-outcome-rows
 */
import type { MarkOutcomeRow } from '../../core/turn-power/mark-record/mark-outcomes.js';
import { currentAuditActor } from './audit-context.js';
import { auditTrail, recordAudit } from './audit-trail.js';

/** The audit action a refusal, reroute or decline writes. */
const MARK_REFUSED_ACTION = 'turn.mark_refused';

/** The audit action a mark-caused card writes, when asked and when answered. */
const MARK_CARD_ACTION = 'turn.mark_card';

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
  const turn = { turnId: row.turnId, action: row.action };
  const isCard = row.kind === 'card';
  recordAudit({
    ...(actor ? { actor } : {}),
    source: {
      surface: scope?.surface ?? 'system',
      ...(row.sessionId ? { sessionId: row.sessionId } : {}),
    },
    action: isCard ? MARK_CARD_ACTION : MARK_REFUSED_ACTION,
    operation: 'execute',
    target: { type: 'turn', id: row.turnId ?? row.sessionId ?? 'unknown' },
    outcome: isCard ? 'ok' : 'refused',
    change: [
      isCard
        ? {
            field: 'markCard',
            after: {
              ...turn,
              outcome: row.outcome,
              ...(row.sameSourceDecline ? { sameSourceDecline: row.sameSourceDecline } : {}),
            },
          }
        : { field: 'markRefusal', after: { ...turn, gate: row.gate, outcome: row.outcome } },
    ],
    links: { markEvents: row.markEvents, ...(isCard ? { approvalId: row.approvalId } : {}) },
    summary: isCard
      ? `A marked turn ${CARD_WORDS[row.outcome]} ${row.action}.`
      : `A marked turn was ${REFUSAL_WORDS[row.outcome]}: ${row.action}.`,
  });
}
