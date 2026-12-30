import { Button } from '@dork-labs/ui';
import { useCallback, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { CommunityWireReport } from '@dorkos/shared/community-wire';
import { FlagDialog } from './FlagDialog.js';

const REASONS: readonly CommunityWireReport['reason'][] = [
  'spam',
  'harassment',
  'off_topic',
  'illegal',
  'other',
];

/**
 * Flag one message for the space's owners and admins, with a reason and an optional note. This
 * is the space's own queue; reporting illegal content to the server's admin is the separate
 * Report link. A second flag of the same message by the same person changes nothing.
 */
export function FlagEntry({ entryId, author }: { entryId: string; author: string }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (sent)
    return (
      <span className="small muted mt-1" role="status">
        Flagged for moderators.
      </span>
    );
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        className="mt-1"
        aria-label={`Flag the message from ${author} for moderators`}
        onClick={() => setOpen(true)}
      >
        <ShieldAlert size={14} aria-hidden="true" /> Flag
      </Button>
      {open && (
        <FlagDialog
          title="Flag this message?"
          intro="The space's owner and admins see it in their queue."
          path={`/api/v1/entries/${entryId}/reports`}
          reasons={REASONS}
          initialReason="spam"
          onSent={() => setSent(true)}
          onClose={close}
        />
      )}
    </>
  );
}
