import type { ApprovalMarkReason, PendingApproval } from '@dorkos/shared/approval-schemas';
import { cn } from '@/layers/shared/lib';
import { agentLabelFrom } from '../lib/agent-label';
import { markReasonLine } from '../lib/mark-reason-copy';

interface ApprovalMarkReasonLineProps {
  /** The card. */
  approval: PendingApproval;
  /** Its reason. */
  reason: ApprovalMarkReason;
  /** Whether its words are final (`useSettledCard`); until then it is not shown. */
  settled: boolean;
}

/**
 * The one line saying why a card asks, when outside text is what made it ask. Drawn as plain
 * text and never cut: a long host wraps, so its end always shows.
 */
export function ApprovalMarkReasonLine({ approval, reason, settled }: ApprovalMarkReasonLineProps) {
  // `requestedBy` names an agent only when the card came with one; otherwise it is a plain label.
  const agent =
    approval.hasAgentPath && approval.requestedBy
      ? agentLabelFrom(approval.requestedBy)
      : 'this agent';
  return (
    <p
      data-slot="approval-mark-reason"
      className={cn(
        'text-muted-foreground mt-1.5 text-xs text-pretty [overflow-wrap:anywhere]',
        !settled && 'invisible'
      )}
    >
      {markReasonLine(reason, agent)}
    </p>
  );
}
