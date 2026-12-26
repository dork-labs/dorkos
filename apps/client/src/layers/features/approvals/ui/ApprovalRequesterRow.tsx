import type { ReactNode } from 'react';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import { RequestCode } from '@/layers/shared/ui';
import { useNow } from '@/layers/shared/model';
import { cn } from '@/layers/shared/lib';
import { formatTimeLeft } from '@/layers/features/ask';

/** Past this, a card has no deadline worth counting down: it waits for the person. */
const NO_DEADLINE_AFTER_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * What a card says where its countdown goes. A row that never runs out (a
 * package Full held back, DOR-3427) says it waits rather than counting years.
 *
 * @param expiresAt - The approval's expiry.
 * @param now - The current time in epoch milliseconds.
 */
function approvalTimeLeft(expiresAt: string, now: number): string {
  if (Date.parse(expiresAt) - now > NO_DEADLINE_AFTER_MS) return 'waiting for you';
  return formatTimeLeft(expiresAt, now);
}

interface ApprovalRequesterRowProps {
  /** The approval waiting on a decision. */
  approval: PendingApproval;
  /** Who asked. The only part that is ever cut. */
  children: ReactNode;
  /** Whether the card has been answered: nothing waits any more, so only who asked is left. */
  decided: boolean;
  /** Say that the chat waits on this card. */
  waiting?: boolean;
  /** Show the code a person checks against the confirm sheet. */
  showCode: boolean;
  className?: string;
}

/**
 * Who asked and how long is left, in one shape per width, never per name (DOR-5711).
 *
 * The time changes while the card is open, and "59 min left" is wider than "1 hr left". So on a
 * phone it has a line to itself, where no width can wrap it and move the answers below. From md up
 * everything is on one line, where only who asked is cut.
 */
export function ApprovalRequesterRow({
  approval,
  children,
  decided,
  waiting,
  showCode,
  className,
}: ApprovalRequesterRowProps) {
  const now = useNow(30_000);
  const code = showCode ? approval.requestCode : undefined;
  return (
    <div
      data-slot="approval-requester-row"
      className={cn(
        'text-muted-foreground flex min-w-0 flex-col items-start gap-1 text-xs md:flex-row md:items-center md:gap-2',
        className
      )}
    >
      {children}
      {!decided && (
        <span data-slot="approval-time-left" className="shrink-0 whitespace-nowrap tabular-nums">
          {approvalTimeLeft(approval.expiresAt, now)}
        </span>
      )}
      {!decided && (waiting || code) && (
        <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
          {waiting && <span>Waiting for your yes</span>}
          {code && <RequestCode code={code} />}
        </span>
      )}
    </div>
  );
}
