import { ApprovalRequest, ApprovalRequestBox, Button } from '@/layers/shared/ui';
import type { RequestText } from '../model/use-request-text';

/**
 * The request text behind an action card, whole, in the same box every approval
 * draws its request in. While it loads, and if it doesn't, this says so.
 */
export function ApprovalRequestSection({ text }: { text: RequestText }) {
  if (text.state === 'none') return null;
  return (
    <div data-slot="approval-request-text" className="mt-1.5 min-w-0">
      {text.state === 'ready' ? (
        <ApprovalRequestBox label="Request">
          <ApprovalRequest request={{ state: 'shown', lead: [], fields: [...text.fields] }} />
        </ApprovalRequestBox>
      ) : text.state === 'loading' ? (
        <p
          role="status"
          className="bg-muted text-muted-foreground rounded-md p-2 text-xs leading-5"
        >
          Loading the request…
        </p>
      ) : (
        <div role="alert" className="flex flex-col items-start gap-2 text-xs">
          <p>The request didn’t load, so you can’t allow it yet.</p>
          <Button
            size="sm"
            variant="secondary"
            className="h-11 px-2.5 text-xs md:h-7"
            aria-busy={text.retrying || undefined}
            onClick={text.retry}
          >
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}
