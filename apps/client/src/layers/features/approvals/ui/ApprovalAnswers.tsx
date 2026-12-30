import type { KeyboardEvent, ReactNode } from 'react';
import { cn } from '@/layers/shared/lib';
import { useStillAnswers } from '../model/use-still-answers';

interface ApprovalAnswersProps {
  /** Whether the card may be answered yet (`useSettledCard`). Until then the answers keep their place, unseen. */
  settled: boolean;
  className?: string;
  /** The answer buttons. */
  children: ReactNode;
}

/** One press of Enter is one answer. */
function ignoreHeldEnter(event: KeyboardEvent) {
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
}

/** The place a card's answers sit: unseen until they hold still, and deaf to a press just after a move. */
export function ApprovalAnswers({ settled, className, children }: ApprovalAnswersProps) {
  const ref = useStillAnswers(settled);
  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- Only filters the keys of the buttons inside.
    <div
      ref={ref}
      onKeyDown={ignoreHeldEnter}
      className={cn('relative', className, !settled && 'invisible')}
    >
      {children}
    </div>
  );
}
