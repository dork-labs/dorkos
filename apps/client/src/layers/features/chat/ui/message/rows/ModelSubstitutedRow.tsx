import type { ModelSubstitutedPart } from '@dorkos/shared/types';
import { Bot } from 'lucide-react';
import { CompactResultRow } from '@/layers/shared/ui';

/** Props for {@link ModelSubstitutedRow}. */
interface ModelSubstitutedRowProps {
  /** Display name of the model the session named. */
  fromName: string;
  /** Display name of the replacement selected for the turn. */
  toName: string;
  /** Omitted by older callers whose records described credits coverage. */
  reason?: ModelSubstitutedPart['reason'];
}

/**
 * Explain a replacement in live and reopened chats. The notice can arrive
 * before the request starts and before any model choice has been saved.
 */
export function ModelSubstitutedRow({
  fromName,
  toName,
  reason = 'credits-not-covered',
}: ModelSubstitutedRowProps) {
  return (
    <CompactResultRow
      data-testid="model-substituted-row"
      icon={<Bot aria-hidden="true" className="text-muted-foreground size-3 shrink-0" />}
      label={
        <span className="text-muted-foreground">
          DorkOS chose {toName}.{' '}
          {reason === 'account-not-available' ? (
            <>This account doesn’t offer {fromName}.</>
          ) : (
            <>Credits don’t cover {fromName}. Switch in the model menu.</>
          )}
        </span>
      }
    />
  );
}
