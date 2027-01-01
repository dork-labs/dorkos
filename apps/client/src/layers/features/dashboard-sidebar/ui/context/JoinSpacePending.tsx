import type { ReactNode, Ref } from 'react';
import { ExternalLink } from 'lucide-react';
import type { CommunityConnectionDescriptor } from '@dorkos/shared/community-connections';
import {
  Button,
  ResponsiveDialogBody,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  Spinner,
} from '@/layers/shared/ui';
import {
  CommunityCodeActions,
  CommunityCodeForm,
  communityCodeHeading,
  useCommunityAccountSignIn,
  useCommunityCodeEntry,
  type CommunityApprovalCheck,
} from '@/layers/entities/community';

/** Props for {@link JoinSpacePending}. */
export interface JoinSpacePendingProps {
  /** The connection still waiting at its space. */
  connection: CommunityConnectionDescriptor;
  check: CommunityApprovalCheck;
  /** The approval page, when this app still has its link. */
  approvalUrl: string | undefined;
  /** The approval link, which takes focus once a wait begins. */
  approvalLink: Ref<HTMLAnchorElement>;
  /** The dialog's own status line. */
  status: ReactNode;
  /** Ending the wait: running, or failed. */
  end: { isPending: boolean; isError: boolean };
  onEnd: () => void;
  onClose: () => void;
}

/**
 * The Join dialog while a space has not finished connecting: waiting for the person's approval,
 * then, where the space shows a code, taking it.
 */
export function JoinSpacePending(props: JoinSpacePendingProps) {
  return props.check.needsCode ? <EnterCode {...props} /> : <AwaitApproval {...props} />;
}

function EnterCode({ connection, approvalUrl, end, onEnd }: JoinSpacePendingProps) {
  const accountSignIn = useCommunityAccountSignIn();
  const entry = useCommunityCodeEntry(connection.ref);
  const heading = communityCodeHeading(connection.label);
  return (
    <>
      <ResponsiveDialogHeader>
        <ResponsiveDialogTitle>{heading.title}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription>{heading.description}</ResponsiveDialogDescription>
      </ResponsiveDialogHeader>
      <ResponsiveDialogBody className="space-y-3 py-4">
        <CommunityCodeForm
          address={connection.pinnedOrigin}
          approvalHref={approvalUrl ? accountSignIn.linkFor(approvalUrl) : null}
          entry={entry}
        />
        {end.isError && <EndFailed />}
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <CommunityCodeActions entry={entry} declining={end.isPending} onDecline={onEnd} />
      </ResponsiveDialogFooter>
    </>
  );
}

function AwaitApproval({
  connection,
  check,
  approvalUrl,
  approvalLink,
  status,
  end,
  onEnd,
  onClose,
}: JoinSpacePendingProps) {
  const accountSignIn = useCommunityAccountSignIn();
  return (
    <>
      <ResponsiveDialogHeader>
        <ResponsiveDialogTitle>Approve on {connection.label}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription asChild>
          <div className="space-y-1">
            <p>Approve this DorkOS on {connection.label}’s site.</p>
            {approvalUrl && accountSignIn.signsInWithAccount(approvalUrl) && (
              <p>Sign in there with your DorkOS account.</p>
            )}
            <p>If it shows a code, you’ll type it here next.</p>
          </div>
        </ResponsiveDialogDescription>
      </ResponsiveDialogHeader>
      <ResponsiveDialogBody className="space-y-3 py-4">
        <p className="text-muted-foreground text-xs break-all">{connection.pinnedOrigin}</p>
        {status}
        <p className="flex items-center gap-2 text-sm">
          <Spinner /> Waiting for your approval
        </p>
        {approvalUrl ? (
          <Button asChild>
            <a
              ref={approvalLink}
              href={accountSignIn.linkFor(approvalUrl)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open {connection.label} to approve
              <ExternalLink className="size-(--size-icon-xs)" aria-hidden />
            </a>
          </Button>
        ) : (
          <p className="text-muted-foreground text-sm">
            Approve in the tab that opened. Closed it? Cancel and connect again.
          </p>
        )}
        {end.isError ? (
          <EndFailed />
        ) : (
          Boolean(check.error) && (
            <div role="alert" className="space-y-2 text-sm">
              <p>Couldn’t check approval. Try again.</p>
              <Button
                size="sm"
                variant="secondary"
                onClick={check.retry}
                disabled={check.isFetching}
              >
                Check approval
              </Button>
            </div>
          )
        )}
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <Button type="button" variant="secondary" onClick={onClose}>
          Close
        </Button>
        <Button variant="secondary" disabled={end.isPending} onClick={onEnd}>
          {end.isPending ? 'Cancelling…' : 'Cancel approval'}
        </Button>
      </ResponsiveDialogFooter>
    </>
  );
}

function EndFailed() {
  return (
    <p role="alert" className="text-sm">
      Couldn’t confirm it was cancelled. Refresh to check.
    </p>
  );
}
