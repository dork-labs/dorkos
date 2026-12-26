import { ApprovalAnswerNote } from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';

/** Why a yes from this browser opens the shared confirmation sheet. */
export function ApprovalStepUpNote({
  approval,
  onNetwork,
  className,
}: {
  approval: PendingApproval;
  /** Whether this browser is on the network, as the card settled on it. */
  onNetwork: boolean;
  className?: string;
}) {
  return (
    <ApprovalAnswerNote
      className={cn('max-w-xs @[34rem]/approval:text-right', className)}
      context={{
        answerNeedsStepUp: approval.answerNeedsStepUp ?? false,
        answeringFrom: approval.answeringFrom,
        onNetwork,
      }}
    />
  );
}
