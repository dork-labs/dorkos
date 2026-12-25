import { useState } from 'react';
import type { ApprovalMarkReason, PendingApproval } from '@dorkos/shared/approval-schemas';
import { usePendingApprovals } from '@/layers/entities/attention';
import { agentLabelFrom } from '../lib/agent-label';
import { markReasonLine } from '../lib/mark-reason-copy';

/**
 * The one line saying why a card asks, when outside text is what made it ask. Drawn as plain
 * text and never cut: a long host wraps, so its end always shows.
 */
function ReasonLine({ approval, reason }: ApprovalMarkReasonLineProps) {
  // `requestedBy` names an agent only when the card came with one; otherwise it is a plain label.
  const agent =
    approval.hasAgentPath && approval.requestedBy
      ? agentLabelFrom(approval.requestedBy)
      : 'this agent';
  return (
    <p
      data-slot="approval-mark-reason"
      className="text-muted-foreground mt-1.5 text-xs [overflow-wrap:anywhere]"
    >
      {markReasonLine(reason, agent)}
    </p>
  );
}

/**
 * The line for a card drawn in a chat. A chat's stream has readers who may not see names, so its
 * card says only what kind of place was read; the person's own list has the names, and this takes
 * them from there. Kept once found: the list drops the card as it is answered, while the chat's
 * receipt still shows.
 */
function InChatReasonLine({ approval, reason }: ApprovalMarkReasonLineProps) {
  const { approvals } = usePendingApprovals();
  const listed = approvals.find((a) => a.approvalId === approval.approvalId)?.markReason;
  const [named, setNamed] = useState(listed);
  if (listed && listed !== named) setNamed(listed);
  return <ReasonLine approval={approval} reason={listed ?? named ?? reason} />;
}

interface ApprovalMarkReasonLineProps {
  /** The card. */
  approval: PendingApproval;
  /** Its reason. */
  reason: ApprovalMarkReason;
  /** The card is drawn in a chat row. */
  inChat?: boolean;
}

/** Why a card asks, on every card outside text caused; see {@link ReasonLine}. */
export function ApprovalMarkReasonLine({ inChat, ...props }: ApprovalMarkReasonLineProps) {
  // Only a read has a name to find.
  return inChat && props.reason.kind === 'reads' ? (
    <InChatReasonLine {...props} />
  ) : (
    <ReasonLine {...props} />
  );
}
