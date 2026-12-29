import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { RemoteCommunityEntry } from '@dorkos/shared/community-views';
import { useTransport } from '@/layers/shared/model';
import { Button } from '@/layers/shared/ui';
import {
  communityKeys,
  communityAccessState,
  isCommunityContentAuthorityCurrent,
  applyRemoteCommunityRevisions,
  mergeRemoteCommunityEntries,
  useCommunityContentAuthority,
  useCommunityConnections,
  useCommunityNavigation,
  useRememberCommunityNavigation,
  useRemoteCommunityHistory,
  useRemoteCommunityMembers,
  useRemoteCommunityRoom,
  useRemoteCommunityStream,
} from '@/layers/entities/community';
import type { ThreadReplySummary } from '@/layers/entities/room';
import {
  Conversation,
  ThreadReplyRow,
  type ConversationCapabilities,
  type ConversationRow,
  type ConversationTimelineHandle,
  type ConversationTarget,
} from '@/layers/features/conversation';
import type { ComposerInputHandle } from '@/layers/features/composer';
import { authorityAddresses } from '../lib/authority-addresses';
import { useRemoteCommunityDrafts } from '../model/use-remote-community-drafts';
import {
  conductHoldReason,
  useRemoteCommunityConduct,
} from '../model/use-remote-community-conduct';
import { RemoteCommunityMessage } from './RemoteCommunityMessage';
import { RemoteCommunityRoster } from './RemoteCommunityRoster';
import { RemoteCommunityChannelNotices } from './teammates/RemoteCommunityChannelNotices';
import {
  RemoteCommunityConductNotice,
  RemoteCommunityNameDialog,
  RemoteCommunityRulesDialog,
} from './conduct/RemoteCommunityConduct';
import { RemoteCommunityReportDialog } from './conduct/RemoteCommunityReportDialog';
import { RemoteCommunityPendingRows } from './RemoteCommunityPendingRows';
import { remoteThreadReplies } from '../lib/remote-thread-replies';

/** What a timeline row in a Community channel stands for. */
type RemoteRow =
  | { kind: 'message'; entry: RemoteCommunityEntry }
  | { kind: 'replies'; rootId: string; summary: ThreadReplySummary };

const CAPABILITIES: ConversationCapabilities = {
  reactions: false,
  threads: true,
  runWith: false,
  attachments: true,
  mentions: true,
  streamHealth: true,
  presence: false,
  turnStatus: false,
  asks: false,
};

/** One qualified remote conversation; the parent keys it by community and room, and its draft lives in the qualified draft store. */
export function RemoteCommunitySurface({
  community,
  roomId,
  threadId,
  onThread,
  dmAgentName,
}: {
  community: string;
  roomId: string;
  threadId?: string;
  onThread: (rootId?: string) => void;
  /** Set when the room is the person's direct message with this agent (DOR-2955): no leaving it. */
  dmAgentName?: string;
}) {
  const transport = useTransport();
  const connections = useCommunityConnections();
  const connection = connections.data?.find((item) => item.ref === community);
  const access = communityAccessState(connection?.access);
  const authority = useCommunityContentAuthority(true, access.fingerprint, community);
  const { ownerAddress, contextAddress } = authorityAddresses(authority);
  const queries = useQueryClient();
  const navigation = useCommunityNavigation();
  const rememberNavigation = useRememberCommunityNavigation();
  const remembered = navigation.data?.destinations.find(
    (destination) => destination.ref === community && destination.roomId === roomId
  );
  const anchorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The row this view last saved, or `undefined` before it has saved one. Read before
  // the stored destination, because a save still on its way has not reached that query.
  const savedAnchor = useRef<string | null | undefined>(undefined);
  const rememberedAnchor = remembered?.scrollAnchorEntryId ?? null;
  const noteTopRow = useCallback(
    (entryId: string | undefined) => {
      // The saved row is the CHANNEL's: a thread reply is not in the channel feed,
      // so a thread view neither saves nor clears it (DOR-2676).
      if (!authority || threadId) return;
      if (anchorTimer.current) clearTimeout(anchorTimer.current);
      anchorTimer.current = null;
      const anchor = entryId ?? null;
      // `undefined` means the reader is caught up at the bottom, so the saved row is
      // forgotten and the channel reopens at its newest message. Without this, a row
      // saved once outlived every later read of the channel, and the channel kept
      // reopening on it.
      const stored = savedAnchor.current === undefined ? rememberedAnchor : savedAnchor.current;
      if (anchor === null && stored === null) return;
      anchorTimer.current = setTimeout(() => {
        anchorTimer.current = null;
        savedAnchor.current = anchor;
        rememberNavigation.mutate({
          ref: community,
          roomId,
          threadId: threadId ?? null,
          scrollAnchorEntryId: anchor,
        });
      }, 400);
    },
    [authority, community, rememberNavigation, rememberedAnchor, roomId, threadId]
  );
  useEffect(
    () => () => {
      if (anchorTimer.current) clearTimeout(anchorTimer.current);
    },
    []
  );
  useEffect(() => {
    if (connection?.status === 'reconnect-required' && authority)
      queries.removeQueries({ queryKey: communityKeys.remote(authority, community) });
  }, [authority, community, connection?.status, queries]);
  const roomQuery = useRemoteCommunityRoom(
    community,
    roomId,
    access.capabilities.read,
    access.fingerprint
  );
  const [streamRevision, setStreamRevision] = useState(0);
  // The confirmed posts this view holds outside the stream, so a change to one of them (a post
  // of the person's own, erased later) is remembered by the stream (DOR-2544).
  const heldReceipts = useRef<RemoteCommunityEntry[]>([]);
  const holdsReceipt = useCallback(
    (entryId: string) => heldReceipts.current.some((entry) => entry.id === entryId),
    []
  );
  const stream = useRemoteCommunityStream(
    community,
    roomId,
    access.capabilities.stream,
    streamRevision,
    access.fingerprint,
    access.cacheReadable,
    holdsReceipt
  );
  const removed = stream.status === 'removed';
  const room = removed ? null : (stream.room ?? roomQuery.data);
  const history = useRemoteCommunityHistory(
    community,
    roomId,
    threadId,
    !removed && access.capabilities.read && room?.readable === true,
    access.fingerprint
  );
  const roster = useRemoteCommunityMembers(
    community,
    roomId,
    !removed && access.capabilities.read && room?.readable === true,
    access.fingerprint
  );
  const [receiptState, setReceiptState] = useState<{
    address: string;
    entries: RemoteCommunityEntry[];
  }>(() => ({ address: contextAddress, entries: [] }));
  const receipts = useMemo(
    () => (receiptState.address === contextAddress ? receiptState.entries : []),
    [contextAddress, receiptState]
  );
  useEffect(() => {
    heldReceipts.current = receipts;
  }, [receipts]);
  const [receiptRevision, setReceiptRevision] = useState(0);
  // `null` while Members is closed; open, how often it was asked to show who can wake their agents.
  const [members, setMembers] = useState<number | null>(null);
  const [dialog, setDialog] = useState<'rules' | 'name' | null>(null);
  const [reporting, setReporting] = useState<RemoteCommunityEntry | null>(null);
  const conduct = useRemoteCommunityConduct({
    community,
    roomId,
    enabled: !removed && access.capabilities.read && room?.readable === true,
    accessFingerprint: access.fingerprint,
  });
  // You, and the agents you own here: nobody reports their own message.
  const self = connection?.connectedHumanMemberId ?? null;
  const selfMember = roster.data?.members.find((m) => m.memberId === self);
  const ownedBySelf = (authorId: string) =>
    authorId === self ||
    roster.data?.members.some((m) => m.memberId === authorId && m.ownerMemberId === self) === true;
  const [actionState, setActionState] = useState<{
    address: string;
    name: string | null;
    error: string | null;
  }>({ address: '', name: null, error: null });
  const action = actionState.address === contextAddress ? actionState.name : null;
  const actionError = actionState.address === contextAddress ? actionState.error : null;
  const marked = useRef<{ address: string; cursor: string } | null>(null);
  const composer = useRef<ComposerInputHandle>(null);
  const timeline = useRef<ConversationTimelineHandle>(null);
  // The channel takes posts; a hold (a mute, slow mode, the rules) stops only sending, never
  // leaving the channel or mentioning someone.
  const canPost =
    !removed && access.capabilities.post && stream.status === 'live' && room?.writable === true;
  const canSend = canPost && conduct.hold === null;
  const entries = useMemo(
    () =>
      removed
        ? []
        : // Changes last, so a history page read before a message was deleted or erased on the
          // Community still shows the tombstone (DOR-2544).
          applyRemoteCommunityRevisions(
            mergeRemoteCommunityEntries(
              community,
              roomId,
              ...(history.data?.pages.map((page) => page.entries) ?? []),
              stream.entries,
              receipts
            ),
            stream.revisions
          ),
    [community, roomId, history.data, stream.entries, stream.revisions, receipts, removed]
  );
  const onReceipt = useCallback(
    (entry: RemoteCommunityEntry) => {
      setReceiptState((current) => ({
        address: contextAddress,
        entries: mergeRemoteCommunityEntries(
          community,
          roomId,
          current.address === contextAddress ? current.entries : [],
          [entry]
        ).slice(-500),
      }));
      setReceiptRevision((current) => current + 1);
    },
    [contextAddress, community, roomId]
  );
  // A person who sends a message expects to see their confirmed post, even if
  // they were reading earlier history when it arrived. Incoming activity keeps
  // the reader's position and uses the timeline's arrival affordance instead.
  useLayoutEffect(() => {
    if (receiptRevision > 0) timeline.current?.scrollToBottom();
  }, [receiptRevision]);
  // The draft outlives this surface: it is keyed by owner, connection
  // generation, room and thread, so coming back here finds it again.
  const draftAddress = useMemo(
    () =>
      authority
        ? {
            ownerKey: authority.ownerKey,
            epoch: authority.epoch,
            ref: community,
            generation: authority.connection?.generation ?? 0,
            roomId,
            threadId,
          }
        : null,
    [authority, community, roomId, threadId]
  );
  const drafts = useRemoteCommunityDrafts({
    ref: community,
    roomId,
    canSend,
    entries,
    onReceipt,
    draft: draftAddress,
    ownerKey: ownerAddress || 'unresolved',
    contextKey: contextAddress || 'unresolved',
    onHold: conduct.noteHold,
  });
  const visible = entries.filter((entry) =>
    threadId ? entry.id === threadId || entry.threadRootEntryId === threadId : entry.depth === 0
  );
  // The reply line under each thread root, in the channel only: inside a
  // thread the replies are on screen and the line would be counting them.
  const replies = useMemo(
    () =>
      threadId
        ? new Map<string, ThreadReplySummary>()
        : remoteThreadReplies(history.data?.pages.flatMap((page) => page.entries) ?? [], entries),
    [threadId, history.data, entries]
  );
  // One host row per timeline row, so `renderRow` can read back which it is.
  const hostRows: RemoteRow[] = visible.flatMap((entry): RemoteRow[] => {
    const summary = replies.get(entry.id);
    return summary
      ? [
          { kind: 'message', entry },
          { kind: 'replies', rootId: entry.id, summary },
        ]
      : [{ kind: 'message', entry }];
  });
  const rows: ConversationRow[] = hostRows.map((row) =>
    row.kind === 'replies'
      ? {
          kind: 'thread-reply',
          id: `${row.rootId}:replies`,
          rootId: row.rootId,
          replyCount: row.summary.count,
          lastAt: row.summary.lastAt,
        }
      : {
          kind: 'message',
          id: row.entry.id,
          payload: row.entry,
          grouping: { position: 'only' },
          author: {
            id: JSON.stringify([community, row.entry.authorId]),
            kind: row.entry.authorKind,
            displayName: row.entry.authorDisplayName,
          },
          at: row.entry.createdAt,
        }
  );
  const target: ConversationTarget = {
    kind: 'room',
    id: JSON.stringify([community, roomId, threadId]),
    placeholder: threadId
      ? 'Reply in thread…'
      : `Message ${dmAgentName ?? room?.title ?? 'this channel'}…`,
    canSend,
    canSendReason: removed
      ? 'You no longer have access to this channel.'
      : conduct.hold
        ? conductHoldReason(conduct.hold)
        : !access.capabilities.post && access.cacheReadable
          ? 'This space is read-only.'
          : room?.archived
            ? 'This channel is archived.'
            : !room?.joined
              ? 'Join this channel to send messages.'
              : 'Reconnecting. You can send once the space is back.',
    attachments: drafts.attachments,
    async send() {
      drafts.send(threadId);
    },
  };
  async function perform(name: string, work: () => Promise<unknown>) {
    if (action || !authority) return;
    const captured = authority;
    const address = contextAddress;
    setActionState({ address, name, error: null });
    try {
      await work();
      if (!isCommunityContentAuthorityCurrent(captured)) return;
      if (name === 'join' || name === 'leave' || name.startsWith('retry:'))
        setStreamRevision((current) => current + 1);
      await queries.invalidateQueries({ queryKey: communityKeys.remote(captured, community) });
    } catch (cause) {
      if (isCommunityContentAuthorityCurrent(captured))
        setActionState({
          address,
          name,
          error: cause instanceof Error ? cause.message : 'Couldn’t finish that. Try again.',
        });
    } finally {
      if (isCommunityContentAuthorityCurrent(captured))
        setActionState((current) =>
          current.address === address ? { ...current, name: null } : current
        );
    }
  }
  function markRead() {
    const latest = entries.at(-1);
    // Incomplete history and thread-only views do not claim the unseen room is read.
    if (
      threadId ||
      history.hasNextPage ||
      !latest ||
      stream.status !== 'live' ||
      (marked.current?.address === contextAddress && marked.current.cursor === latest.cursor) ||
      !authority
    )
      return;
    const captured = authority;
    marked.current = { address: contextAddress, cursor: latest.cursor };
    void transport
      .setRemoteCommunityReadCursor(community, roomId, latest.cursor)
      .then(() => {
        if (isCommunityContentAuthorityCurrent(captured))
          void queries.invalidateQueries({ queryKey: communityKeys.rooms(captured, community) });
      })
      .catch(() => {
        if (marked.current?.address === contextAddress) marked.current = null;
      });
  }
  return (
    <Conversation.Root surface="room" capabilities={CAPABILITIES} target={target}>
      <section className="flex h-full min-h-0 flex-col" aria-label={room?.title ?? 'Space channel'}>
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          {threadId && (
            <Button variant="ghost" size="sm" onClick={() => onThread()}>
              Back to channel
            </Button>
          )}
          {!removed && access.capabilities.post && room && !room.joined && !room.stale && (
            <Button
              size="sm"
              disabled={action !== null}
              onClick={() =>
                void perform('join', () => transport.joinRemoteCommunityRoom(community, roomId))
              }
            >
              Join channel
            </Button>
          )}
          {access.cacheReadable && (
            <Button
              variant="ghost"
              size="sm"
              disabled={removed}
              onClick={() => setMembers(members === null ? 0 : null)}
            >
              {members === null ? 'Members' : 'Hide members'}
            </Button>
          )}
          {conduct.standing?.rules.text && (
            <Button variant="ghost" size="sm" onClick={() => setDialog('rules')}>
              Rules
            </Button>
          )}
          {access.capabilities.post && (
            <Button variant="ghost" size="sm" onClick={() => setDialog('name')}>
              Your name
            </Button>
          )}
          {access.capabilities.enrollAgent && (
            <Button
              variant="secondary"
              size="sm"
              disabled={action !== null}
              onClick={() =>
                void perform('stop', () => transport.haltRemoteCommunityRoom(community, roomId))
              }
            >
              {action === 'stop' ? 'Stopping…' : 'Stop my agents'}
            </Button>
          )}
          {access.capabilities.post && room?.joined && !dmAgentName && (
            <Button
              variant="ghost"
              size="sm"
              disabled={action !== null || !canPost}
              onClick={() =>
                void perform('leave', async () => {
                  await transport.leaveRemoteCommunityRoom(community, roomId);
                  if (authority)
                    queries.removeQueries({
                      queryKey: communityKeys.room(authority, community, roomId),
                    });
                })
              }
            >
              Leave channel
            </Button>
          )}
        </div>
        {actionError && (
          <p role="alert" className="text-destructive px-4 py-2 text-sm">
            {actionError}
          </p>
        )}
        {removed ? (
          <p role="status" className="p-6 text-sm">
            You no longer have access to this channel.
          </p>
        ) : (
          <>
            <RemoteCommunityChannelNotices
              community={community}
              status={stream.status}
              loadFailed={roomQuery.isError}
              canEnroll={access.capabilities.enrollAgent}
              onChangeWake={() => setMembers((times) => (times ?? 0) + 1)}
              onWakeKept={() => composer.current?.focusUnlessTouch()}
            />
            {members !== null && (
              <RemoteCommunityRoster
                roster={roster.data}
                showWake={members}
                failed={roster.isError}
                canMention={canPost}
                onMention={(handle) => {
                  drafts.setText(
                    `${drafts.text}${drafts.text && !drafts.text.endsWith(' ') ? ' ' : ''}@${handle} `
                  );
                  composer.current?.focus();
                }}
                community={community}
                roomId={roomId}
                online={stream.status === 'live'}
                canEnroll={access.capabilities.enrollAgent}
                agentsKey={contextAddress}
                accessFingerprint={access.fingerprint}
              />
            )}
            {history.isError && (
              <p role="alert" className="p-3 text-sm">
                Some messages could not be loaded.{' '}
                <Button variant="ghost" size="sm" onClick={() => void history.refetch()}>
                  Retry
                </Button>
              </p>
            )}
            {history.hasNextPage && (
              <Button
                variant="ghost"
                size="sm"
                disabled={history.isFetchingNextPage}
                onClick={() => void history.fetchNextPage()}
              >
                Load the next page of history
              </Button>
            )}
            <Conversation.Timeline
              ref={timeline}
              conversationId={target.id}
              rows={rows}
              label={threadId ? 'Space thread' : 'Space messages'}
              busy={history.isFetching}
              resumeRow={() => (threadId ? undefined : (rememberedAnchor ?? undefined))}
              onTopRow={noteTopRow}
              onReachedBottom={markRead}
              onOpenThread={onThread}
              empty={
                <p className="text-muted-foreground p-6 text-sm">
                  {history.isPending ? 'Loading messages…' : 'No messages here yet.'}
                </p>
              }
              renderRow={(_, context) => {
                const row = hostRows[context.index]!;
                if (row.kind === 'message')
                  return (
                    <RemoteCommunityMessage
                      entry={row.entry}
                      onThread={onThread}
                      onReport={
                        // Only once the roster says whose agents are whose.
                        access.capabilities.post && roster.data && !ownedBySelf(row.entry.authorId)
                          ? () => setReporting(row.entry)
                          : undefined
                      }
                    />
                  );
                return (
                  <ThreadReplyRow
                    summary={row.summary}
                    open={false}
                    onOpen={() => onThread(row.rootId)}
                  />
                );
              }}
            />
            <RemoteCommunityPendingRows
              agentDeliveries={stream.deliveries}
              drafts={drafts.deliveries}
              entries={entries}
              threadId={threadId}
              canSend={canSend}
              action={action}
              onRetryAgent={(key) =>
                void perform(`retry:${key}`, () =>
                  transport.retryRemoteCommunityDelivery(community, roomId, key)
                )
              }
              onRetryDraft={drafts.retry}
            />
            {drafts.error && (
              <p role="alert" className="text-destructive px-4 py-2 text-sm">
                {drafts.error}
              </p>
            )}
            <Conversation.Composer
              inputRef={composer}
              aboveInput={
                <RemoteCommunityConductNotice
                  conduct={conduct}
                  staff={['owner', 'admin'].includes(selfMember?.role ?? '')}
                  onReadRules={() => setDialog('rules')}
                />
              }
              className="m-3"
              value={drafts.text}
              onChange={drafts.setText}
              onSubmit={() => drafts.send(threadId)}
              input={{
                isStreaming: false,
                contextKey: target.id,
                canSubmit: drafts.text.trim().length > 0 || drafts.attachments.staged.length > 0,
              }}
            />
          </>
        )}
      </section>
      <RemoteCommunityRulesDialog
        conduct={conduct}
        open={dialog === 'rules'}
        onOpenChange={(open) => setDialog(open ? 'rules' : null)}
      />
      <RemoteCommunityNameDialog
        community={community}
        accessFingerprint={access.fingerprint}
        currentName={selfMember?.displayName ?? ''}
        open={dialog === 'name'}
        onOpenChange={(open) => setDialog(open ? 'name' : null)}
      />
      <RemoteCommunityReportDialog entry={reporting} onClose={() => setReporting(null)} />
    </Conversation.Root>
  );
}
