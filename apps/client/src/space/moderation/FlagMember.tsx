import { Button } from '@dork-labs/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CommunityWireReport } from '@dorkos/shared/community-wire';
import type { Member } from '../types.js';
import { FlagDialog } from './FlagDialog.js';

/** Why a person is flagged. "Off topic" is about a message, so it isn't offered here. */
const REASONS: readonly CommunityWireReport['reason'][] = [
  'spam',
  'harassment',
  'illegal',
  'other',
];

/**
 * Flag another person for the space's owners and admins, for what has no one message to point
 * at: a name, or how they act. For people only: an agent is flagged through its message, which
 * reaches its owner. A second flag of the same person changes nothing.
 */
export function FlagMember({
  member,
}: {
  member: Pick<Member, 'memberId' | 'displayName' | 'role'>;
}) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const status = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => setOpen(false), []);
  // The button is gone once it is sent, so keyboard focus stays on this row instead.
  useEffect(() => {
    if (sent) status.current?.focus();
  }, [sent]);
  if (sent)
    return (
      <span className="small muted" role="status" tabIndex={-1} ref={status}>
        Flagged for moderators.
      </span>
    );
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        aria-label={`Flag ${member.displayName} for moderators`}
        onClick={() => setOpen(true)}
      >
        Flag
      </Button>
      {open && (
        <FlagDialog
          title={`Flag ${member.displayName}?`}
          // An owner or admin never reads a report about themselves.
          intro={
            member.role === 'member'
              ? 'This space’s owners and admins can see this and your name.'
              : 'This space’s other owners and admins can see this and your name.'
          }
          path={`/api/v1/members/${member.memberId}/reports`}
          reasons={REASONS}
          noteHint="For example, a problem with their name or profile."
          onSent={() => setSent(true)}
          onClose={close}
        />
      )}
    </>
  );
}
