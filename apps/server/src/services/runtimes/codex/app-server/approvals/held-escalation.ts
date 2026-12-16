/**
 * A held Codex turn's requests to step outside its sandbox (a command approval, or a request for
 * more permissions) are declined, never put to a person (Security, DOR-5023): what the sandbox
 * keeps read-only for a held turn must not be one click away. The hold is read live, at the card
 * and again at the answer, and each refusal is recorded in Activity with the hold that applied.
 *
 * @module services/runtimes/codex/app-server/approvals/held-escalation
 */
import {
  heldEscalationNotice,
  heldEscalationReason,
} from '../../../claude-code/audit-tool-hooks.js';
import type { MappedServerRequest, ServerRequestTurnView } from '../server-requests.js';

/**
 * Decline a mapped escalation card when the turn is held, or recheck the hold when it is answered.
 *
 * @param turn - The open turn, for its live hold.
 * @param mapped - The request as mapped for a turn that is not held.
 */
export function heldEscalation(
  turn: ServerRequestTurnView,
  mapped: MappedServerRequest
): MappedServerRequest {
  const held = turn.heldWrites;
  if (!held || !('kind' in mapped)) return mapped;
  const refusal = (): string | undefined => {
    const heldBy = held.holdNow();
    if (!heldBy) return undefined;
    const call = {
      toolCallId: mapped.interactionId,
      toolName: mapped.toolName,
      input: mapped.card.data.input,
    };
    held.record(call, heldEscalationReason(heldBy));
    return heldEscalationNotice(heldBy);
  };
  const notice = refusal();
  if (notice) {
    return {
      refuse: mapped.replies.deny,
      why: 'A held turn asked to run outside its sandbox',
      notice,
    };
  }
  const earlier = mapped.replies.approvalRefusal;
  return {
    ...mapped,
    replies: { ...mapped.replies, approvalRefusal: () => earlier?.() ?? refusal() },
  };
}
