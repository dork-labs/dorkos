/**
 * Retire one approval everywhere at once: its card on every surface, and the
 * escalation clock its request started (DOR-1570). The single funnel every
 * ending passes through, whether `ApprovalService` ended the row or the
 * requester withdrew it (`approval-withdrawal.ts`, DOR-4586).
 *
 * @module services/core/approvals/approval-settle
 */
import type { ApprovalOutcome } from '@dorkos/shared/approval-schemas';
import { broadcastApprovalResolved } from './approval-events.js';
import { resolveCapabilityApproval } from '../../notifications/emitters/capability-approval.js';
import { reportApprovalAnswered } from '../../../lib/telemetry-events/product-events.js';

/**
 * Retire an approval's card and stop its escalation, after its row was ended.
 * Idempotent: a second call for one id changes nothing a person sees.
 *
 * A caller that ended the row with an answer, or found it ran out, passes when
 * it was asked, and the anonymous `agent_approval_answered` usage event is
 * sent (DOR-5002). Spending a yes, a withdrawal and a retirement pass nothing,
 * so each answer is counted once.
 *
 * @param approvalId - ULID of the approval that ended.
 * @param outcome - How it ended.
 * @param askedAt - When it was asked, for an answer or an expiry.
 */
export function settleApproval(
  approvalId: string,
  outcome: ApprovalOutcome | 'action_renamed',
  askedAt?: string
): void {
  resolveCapabilityApproval(approvalId);
  broadcastApprovalResolved(approvalId, outcome);
  if (askedAt && (outcome === 'granted' || outcome === 'denied' || outcome === 'expired')) {
    reportApprovalAnswered(outcome, askedAt);
    try {
      answered?.(approvalId, outcome);
    } catch {
      // A record of the answer never costs the card its ending.
    }
  }
}

/** Told each answer once, as it is counted: the mark record's card rows, wired at startup. */
let answered: ((approvalId: string, outcome: ApprovalOutcome) => void) | undefined;

/**
 * Set who is told each card's answer (granted, denied or expired) once, or `undefined` for none.
 * Called once at startup (`startup/records/record-ports.ts`); a throw from it is swallowed.
 *
 * @param next - Told the approval id and how it ended.
 */
export function setApprovalAnsweredListener(
  next: ((approvalId: string, outcome: ApprovalOutcome) => void) | undefined
): void {
  answered = next;
}
