import { useId, useState, type ReactNode, type RefObject } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  COMMUNITY_REPORT_NOTE_MAX_LENGTH,
  type CommunityReportReason,
} from '@dorkos/shared/community-adapter';
import type { RemoteCommunityEntry, RemoteCommunityMember } from '@dorkos/shared/community-views';
import { useTransport } from '@/layers/shared/model';
import {
  Button,
  Label,
  RadioGroup,
  RadioGroupItem,
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  Textarea,
} from '@/layers/shared/ui';

type ReportInput = { reason: CommunityReportReason; note?: string };

/** Each reason, in the words a person picks it by. */
const REASONS: { value: CommunityReportReason; label: string }[] = [
  { value: 'spam', label: 'Spam' },
  { value: 'harassment', label: 'Harassment' },
  { value: 'off_topic', label: 'Off topic' },
  { value: 'illegal', label: 'Against the law' },
  { value: 'other', label: 'Something else' },
];
/** Why a person is reported: "off topic" is about a message. */
const PERSON_REASONS = REASONS.filter((item) => item.value !== 'off_topic');

/**
 * Report someone else's message to the space's owners and admins: a reason, and a note only
 * they read. The reporter is never told what they did about it.
 */
export function RemoteCommunityReportDialog({
  entry,
  onClose,
}: {
  entry: RemoteCommunityEntry | null;
  onClose: () => void;
}) {
  const transport = useTransport();
  return (
    <ResponsiveDialog open={entry !== null} onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-md">
        {entry && (
          <ReportForm
            key={entry.id}
            title="Report message"
            line="This space’s owners and admins review reports."
            subject={
              <p className="text-muted-foreground line-clamp-3 text-sm">
                {entry.authorDisplayName}: {entry.text}
              </p>
            }
            reasons={REASONS}
            noteHint="Only owners and admins see this."
            send={(input) =>
              transport.reportRemoteCommunityEntry(entry.community, entry.roomId, entry.id, input)
            }
            sentMessage="Message reported"
            onClose={onClose}
          />
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/**
 * Report another person to the space's owners and admins, for what has no one message to point
 * at: a name, or how they act. It says who sees the report, and the reporter's name, first.
 */
export function RemoteCommunityReportPersonDialog({
  person,
  openerRef,
  onClose,
}: {
  person: RemoteCommunityMember | null;
  /** The button that opened it. With no trigger of its own, closing would drop focus. */
  openerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const transport = useTransport();
  return (
    <ResponsiveDialog open={person !== null} onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent
        className="sm:max-w-md"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          openerRef.current?.focus();
        }}
      >
        {person && (
          <ReportForm
            key={person.memberId}
            title={`Report ${person.displayName}`}
            // An owner or admin never reads a report about themselves.
            line={
              person.role === 'member'
                ? 'This space’s owners and admins can see this and your name.'
                : 'This space’s other owners and admins can see this and your name.'
            }
            reasons={PERSON_REASONS}
            noteHint="For example, a problem with their name or profile."
            send={(input) =>
              transport.reportRemoteCommunityMember(person.community, person.memberId, input)
            }
            sentMessage={`${person.displayName} reported`}
            onClose={onClose}
          />
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

function ReportForm({
  title,
  line,
  subject,
  reasons,
  noteHint,
  send,
  sentMessage,
  onClose,
}: {
  title: string;
  line: string;
  subject?: ReactNode;
  reasons: typeof REASONS;
  noteHint: string;
  send: (input: ReportInput) => Promise<void>;
  sentMessage: string;
  onClose: () => void;
}) {
  const ids = useId();
  const [reason, setReason] = useState<CommunityReportReason | null>(null);
  const [note, setNote] = useState('');
  const report = useMutation({
    // The dialog says what went wrong; a toast as well would say it twice.
    meta: { suppressErrorToast: true },
    mutationFn: send,
    onSuccess: () => void toast(sentMessage),
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!reason) return;
        // Closes only its own dialog: once this form is gone, the callback given here never runs.
        report.mutate(
          { reason, ...(note.trim() ? { note: note.trim() } : {}) },
          { onSuccess: onClose }
        );
      }}
    >
      <ResponsiveDialogHeader>
        <ResponsiveDialogTitle>{title}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription>{line}</ResponsiveDialogDescription>
      </ResponsiveDialogHeader>
      <ResponsiveDialogBody alignWithHeader className="space-y-4 py-3">
        {subject}
        <RadioGroup
          aria-label="Reason"
          value={reason ?? ''}
          onValueChange={(value) => setReason(value as CommunityReportReason)}
        >
          {reasons.map((item, index) => (
            <div key={item.value} className="flex items-center gap-2">
              {/* The reason is what sending waits for, so focus starts there, with none picked. */}
              <RadioGroupItem
                value={item.value}
                id={`${ids}-${item.value}`}
                autoFocus={index === 0}
              />
              <Label htmlFor={`${ids}-${item.value}`}>{item.label}</Label>
            </div>
          ))}
        </RadioGroup>
        <div className="space-y-1.5">
          <Label htmlFor={`${ids}-note`}>Note (optional)</Label>
          <Textarea
            id={`${ids}-note`}
            value={note}
            aria-describedby={`${ids}-hint`}
            maxLength={COMMUNITY_REPORT_NOTE_MAX_LENGTH}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
          />
          <p id={`${ids}-hint`} className="text-muted-foreground text-xs">
            {noteHint}
          </p>
        </div>
        {report.error && (
          <p role="alert" className="text-destructive text-sm">
            {report.error instanceof Error && report.error.message
              ? report.error.message
              : 'Couldn’t send the report. Try again.'}
          </p>
        )}
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!reason || report.isPending}>
          {report.isPending ? 'Sending…' : 'Send report'}
        </Button>
      </ResponsiveDialogFooter>
    </form>
  );
}
