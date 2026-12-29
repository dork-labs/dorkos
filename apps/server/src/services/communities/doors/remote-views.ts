/**
 * The browser-safe shapes of a room and an entry read from a space: what this connection may do in
 * the room, and who wrote the entry. The `/api/communities` routes and the `spaces.*` capabilities
 * both answer with these.
 *
 * @module services/communities/doors/remote-views
 */
import type { CommunityEntry, CommunityRoom } from '@dorkos/shared/community-adapter';
import type { CommunityConnectionDescriptor } from '@dorkos/shared/community-connections';

import {
  remoteAuthorOf,
  remoteOriginIdempotencyKeyOf,
  remoteRoomAccessOf,
  remoteSequenceOf,
  remoteThreadReplySeqOf,
} from '../remote/remote-community-adapter.js';
import { getRemoteCommunityOriginIdempotencyKey } from '../remote/state.js';

/**
 * A remote room as the browser sees it: what this connection may do in it.
 *
 * @param room - The room the adapter read.
 * @param remoteCommunityId - The community it belongs to.
 * @param connectionAccess - The connection's verified access.
 */
export function remoteRoom(
  room: CommunityRoom,
  remoteCommunityId: string,
  connectionAccess: NonNullable<CommunityConnectionDescriptor['access']>
) {
  const roomAccess = remoteRoomAccessOf(room);
  if (!roomAccess) throw new Error('Native remote room lost visibility metadata');
  return {
    ...room,
    remoteCommunityId,
    visibility: roomAccess.visibility,
    readable:
      connectionAccess.effective.read && (roomAccess.visibility === 'public' || roomAccess.joined),
    writable: connectionAccess.effective.post && roomAccess.joined && !room.archived,
    joined: roomAccess.joined,
    stale: false,
    cacheCursor: null,
    lastRemoteSeq: 0,
    access: connectionAccess,
  };
}

/**
 * A remote entry as the browser sees it, with its author and, for the owner's own agents, the
 * key that ties it to the post that sent it.
 *
 * @param entry - The entry the adapter read.
 * @param ownerAuthorId - The owner's local author id.
 */
export function remoteEntry(entry: CommunityEntry, ownerAuthorId?: string) {
  const seq = remoteSequenceOf(entry);
  const author = remoteAuthorOf(entry);
  if (seq === undefined || !author)
    throw new Error('Native remote entry lost authoritative metadata');
  const originIdempotencyKey =
    ownerAuthorId && author.kind === 'agent'
      ? (getRemoteCommunityOriginIdempotencyKey(
          entry.community,
          entry.roomId,
          ownerAuthorId,
          entry.id
        ) ?? remoteOriginIdempotencyKeyOf(entry))
      : null;
  const threadLastReplySeq = entry.thread ? remoteThreadReplySeqOf(entry) : undefined;
  return {
    ...entry,
    remoteSeq: seq,
    authorDisplayName: author.displayName,
    authorKind: author.kind,
    ...(originIdempotencyKey ? { originIdempotencyKey } : {}),
    ...(threadLastReplySeq === undefined ? {} : { threadLastReplySeq }),
  };
}
