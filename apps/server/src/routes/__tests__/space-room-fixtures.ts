/**
 * The made-up space `space-room-doors.test.ts` asks about: its connection, one room, one message
 * and one member (DOR-4978).
 *
 * @module routes/__tests__/space-room-fixtures
 */
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import type { CommunityConnectionDescriptor } from '@dorkos/shared/community-connections';

import {
  entry,
  room,
} from '../../services/communities/remote/adapter/remote-community-projection.js';

/** The made-up space. */
export const REF = 'remote_made_up' as CommunityRef;
const AT = '2026-12-01T00:00:00.000Z';

const wireRoom = {
  id: 'room-a',
  name: 'general',
  description: null,
  archived: false,
  createdAt: AT,
  unreadCount: 2,
  visibility: 'public' as const,
  joined: true,
};
/** Its one room, as the adapter answers it. */
export const aRoom = () => room(REF, wireRoom);
/** The one message in it. */
export const anEntry = () =>
  entry(REF, {
    id: 'entry-a',
    channelId: 'room-a',
    seq: 4,
    authorMemberId: 'member-sam',
    authorDisplayName: 'Sam',
    authorKind: 'human',
    text: 'hello',
    mentions: [],
    parentEntryId: null,
    threadRootEntryId: null,
    cursor: 'cursor-a',
    createdAt: AT,
    attachments: [],
  });
/** Its one member besides the owner. */
export const member = {
  community: REF,
  memberId: 'member-sam',
  kind: 'human' as const,
  displayName: 'Sam',
  handle: 'sam',
  role: 'member',
  ownerMemberId: null,
  joinedAt: AT,
};

const ALL = { read: true, post: true, enrollAgent: true, stream: true };
/** A verified connection, unless a case says otherwise. */
export const connection = (
  over: Partial<CommunityConnectionDescriptor> = {}
): CommunityConnectionDescriptor => ({
  ref: REF,
  remoteCommunityId: 'community-a',
  label: 'Made-up space',
  pinnedOrigin: 'https://community.example',
  connectedHumanMemberId: 'member-owner',
  status: 'connected',
  expiresAt: null,
  access: {
    state: 'verified',
    effective: ALL,
    lastKnown: { lifecycle: 'active', capabilities: ALL, verifiedAt: AT },
  },
  attention: { state: 'unavailable', unreadCount: null, mentionCount: null, verifiedAt: null },
  ...over,
});
