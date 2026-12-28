import { History } from 'lucide-react';
import type { QueuedMessage } from '@dorkos/shared/schemas';
import { Button, Notice } from '@/layers/shared/ui';
import { restoredDraftLine } from '../lib/restored-draft-line';

/**
 * The line above a restored draft in the composer: the words below came back
 * after a restart. Send uses them up; Discard drops them on every window.
 */
export function RestoredDraftNotice({
  onDiscard,
  row,
}: {
  onDiscard: () => void;
  row?: Pick<QueuedMessage, 'restoredFrom' | 'answeredLate'>;
}) {
  return (
    <Notice role="status" aria-live="polite" className="mb-2 flex items-start gap-2">
      {/* mt-0.5 centres the 16px icon on the first 20px line, at any width. */}
      <History aria-hidden className="text-muted-foreground mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1">{restoredDraftLine(row)}</p>
      <Button variant="ghost" size="sm" className="shrink-0" onClick={onDiscard}>
        Discard draft
      </Button>
    </Notice>
  );
}
