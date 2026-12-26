import type { ReactNode } from 'react';
import { cn } from '@/layers/shared/lib';
import { useStillAnswers } from '../model/use-still-answers';

interface ApprovalAnswersProps {
  /** Whether the card may be answered yet (`useSettledCard`). Until then the answers keep their place, unseen. */
  settled: boolean;
  className?: string;
  /** The answer buttons. */
  children: ReactNode;
}

/** The place a card's answers sit: unseen until they hold still, and deaf to a press just after a move. */
export function ApprovalAnswers({ settled, className, children }: ApprovalAnswersProps) {
  const ref = useStillAnswers(settled);
  return (
    <div ref={ref} className={cn('relative', className, !settled && 'invisible')}>
      {children}
    </div>
  );
}
