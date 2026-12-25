/**
 * The parts of an approval card the tier gate works out from a call: its verbatim detail, who
 * asked, and why it asks when the turn's outside text raised it. Beside the sentence
 * (`gated-attempt-sentence.ts`); only the gate calls these.
 *
 * @module services/core/capabilities/approval-card/card-fields
 */
import type { ApprovalMarkReason } from '@dorkos/shared/approval-schemas';
import type { AgentIdentity } from '../../agent-identity/agent-identity-service.js';
import { readApprovalInputPath, renderRequesterLabel } from '../../approvals/index.js';
import { markReasonOf } from '../../approvals/mark-reason/mark-reason.js';
// Type-only: the gate imports this module, never the reverse at runtime.
import type { GatedAction, TierEnforcementRequest } from '../tier-enforcement.js';

/**
 * The verbatim value the card shows beside the summary, when the action declares
 * a detail field and the input actually carries a string there. Otherwise the
 * action's own `approvalViewDetail`, when it declares one and it says anything
 * (DOR-4775: the full list of settings a config patch changes).
 *
 * Only a string qualifies. An object or a number rendered into a card would be
 * `[object Object]` or a bare digit sitting under a heading promising the full
 * text, which is worse than showing nothing — and the conformance suite already
 * requires the declared field to be a real one, so a non-string here means the
 * caller simply did not send it (every detail field is optional today).
 *
 * Not swept or capped here: `ApprovalService.request` owns both, so every
 * producer of a detail passes through one place, exactly as summaries do.
 *
 * @param action - The action being gated.
 * @param input - The parsed input the approval binds to.
 * @returns The value to store, or `undefined`.
 */
export function detailFor(action: GatedAction, input: unknown): string | undefined {
  const value = action.approvalDetailField
    ? readApprovalInputPath(input, action.approvalDetailField)
    : undefined;
  return typeof value === 'string' ? value : action.approvalViewDetail?.(input) || undefined;
}

/**
 * The label an approval records for who asked, or its absence for an anonymous one.
 *
 * @param identity - The calling agent, when one was verified.
 */
export function requesterLabel(identity?: AgentIdentity): string | undefined {
  if (!identity) return undefined;
  return renderRequesterLabel(identity.displayName || identity.agentPath);
}

/**
 * Why a card the turn's mark raised asks, as the field the approval request takes. The calling
 * chat is the session the surface verified, or, for a connector call that came with its principal
 * alone, the one its preflight froze.
 *
 * @param request - The gated call.
 */
export function markReasonField(
  request: Pick<
    TierEnforcementRequest,
    'requestingSession' | 'connectorAuthority' | 'identity' | 'permission'
  >
): { markReason: ApprovalMarkReason } {
  const { requestingSession, connectorAuthority, identity, permission } = request;
  return {
    markReason: markReasonOf(
      {
        sessionIds: [requestingSession?.sessionId, connectorAuthority?.sessionId],
        agentPath: identity?.agentPath,
      },
      permission?.teamWriteWhy
    ),
  };
}
