import { Lock } from 'lucide-react';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import { isFloorArea } from '@dorkos/shared/permissions';
import { cn } from '@/layers/shared/lib';
import { NETWORK_ALWAYS_ALLOW_LINE } from '@/layers/features/ask';
import { wholeTurnLine } from '../lib/answer-words';

/** The line a floor-area card shows in place of Always allow. */
const FLOOR_AREA_LINE = 'Always allow isn’t offered here. This always needs your yes.';

/** A line under the answers: small and quiet, beside the summary on a wide card. */
const NOTE = 'text-muted-foreground text-2xs max-w-xs @[34rem]/approval:text-right';

/** Props for {@link ApprovalAnswerNotes}. */
interface ApprovalAnswerNotesProps {
  /** The approval, as the card draws it. */
  approval: PendingApproval;
  /** Who asked, as the card names them. */
  agentLabel: string;
  /** Whether this browser reached DorkOS over the network. */
  onNetwork: boolean;
  /** The id of the whole-turn line, for Allow to point at. */
  wholeTurnId: string;
  /** Set once the turn a yes would have covered is over: the line keeps its place, unsaid. */
  turnOver: boolean;
}

/**
 * What a card says under its answers: why Always allow is missing, only where a setting could never
 * change it, and what else Allow covers. Drawn while the card waits, never beside a receipt.
 */
export function ApprovalAnswerNotes({
  approval,
  agentLabel,
  onNetwork,
  wholeTurnId,
  turnOver,
}: ApprovalAnswerNotesProps) {
  if (onNetwork) {
    return approval.answerNeedsStepUp === true ? null : (
      <p
        data-slot="approval-network-line"
        className="text-muted-foreground text-2xs flex items-center gap-1"
      >
        <Lock className="size-(--size-icon-xs)" aria-hidden /> {NETWORK_ALWAYS_ALLOW_LINE}
      </p>
    );
  }
  return (
    <>
      {approval.area !== null && isFloorArea(approval.area) && (
        <p data-slot="approval-floor-line" className={NOTE}>
          {FLOOR_AREA_LINE}
        </p>
      )}
      {approval.coversTurn && !approval.cannotAllow && (
        <p
          id={wholeTurnId}
          data-slot="approval-whole-turn-line"
          className={cn(NOTE, 'break-words', turnOver && 'invisible')}
        >
          {wholeTurnLine(agentLabel)}
        </p>
      )}
    </>
  );
}
