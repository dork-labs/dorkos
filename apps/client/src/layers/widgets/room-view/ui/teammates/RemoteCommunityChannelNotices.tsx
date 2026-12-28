import { RemoteCommunityWakeNotice } from './RemoteCommunityWakeNotice';

/** What a space channel says above its messages: its connection, a failed load, and who can wake the owner's agents. */
export function RemoteCommunityChannelNotices({
  community,
  status,
  loadFailed,
  canEnroll,
  onOpenMembers,
}: {
  community: string;
  /** The channel's live stream: `live`, or why it isn't. */
  status: string;
  loadFailed: boolean;
  /** Whether the owner may add an agent here. */
  canEnroll: boolean;
  onOpenMembers: () => void;
}) {
  return (
    <>
      {status !== 'live' && (
        <p role="status" className="text-muted-foreground px-4 py-2 text-sm">
          {status === 'connecting'
            ? 'Connecting to the space…'
            : 'Space unavailable. Showing saved messages.'}
        </p>
      )}
      {loadFailed && (
        <p role="alert" className="px-4 py-2 text-sm">
          Couldn’t load this channel.
        </p>
      )}
      <RemoteCommunityWakeNotice
        community={community}
        canEnroll={canEnroll}
        onChange={onOpenMembers}
      />
    </>
  );
}
