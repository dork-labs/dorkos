/**
 * Writes the mark record's rows (spec `fewer-asks` §5.1) to the audit log: one `turn.marked` row
 * per new distinct mark source per turn, which `core/turn-power/mark-record.ts` decides and hands
 * here through its sink. Set at startup (`startup/records/record-ports.ts`).
 *
 * @module services/record/audit/turn-marked-rows
 */
import type { TurnMarkedRow } from '../../core/turn-power/mark-record/mark-record.js';
import { currentAuditActor } from './audit-context.js';
import { auditTrail, recordAudit } from './audit-trail.js';
import { toolActorOf } from './record-tool-use.js';

/** The audit action every mark source writes. */
const TURN_MARKED_ACTION = 'turn.marked';

/**
 * Write one `turn.marked` row, by the agent the turn acts as (for a turn's start, the agent whose
 * home it stands in), else whoever the current scope names.
 *
 * @param row - The row the mark record built.
 * @returns The stored row's id, for the cards and refusals that link to it, or `undefined`.
 */
export function writeTurnMarkedRow(row: TurnMarkedRow): string | undefined {
  const trail = auditTrail();
  if (!trail) return undefined;
  const scope = currentAuditActor();
  const actor = row.agentPath
    ? trail.accounts.agentAtHome(row.agentPath)
    : row.place
      ? toolActorOf('runtime', row.place)
      : (scope?.actor ?? trail.accounts.unidentified('A turn DorkOS could not place'));
  return recordAudit({
    ...(actor ? { actor } : {}),
    source: { surface: scope?.surface ?? 'system', sessionId: row.sessionId },
    action: TURN_MARKED_ACTION,
    operation: 'access',
    target: { type: 'turn', id: row.turnId ?? row.sessionId },
    outcome: 'ok',
    change: [{ field: 'markSource', after: row.markSource }],
    summary: row.summary,
  })?.id;
}
