/**
 * Owner-scoped remote community views served by the local DorkOS API.
 * Credentials and local mirror IDs never cross this boundary. Native sequence
 * metadata orders cached history without interpreting opaque resume cursors.
 * @module shared/community-views
 */
import { z } from 'zod';
import {
  CommunityDeliverySnapshotSchema,
  type CommunityDeliverySnapshot,
} from './community-deliveries.js';
import type { HaltRoomResponse } from './room-schemas.js';
import type { RemoteCommunityDmTransport } from './community-dm-views.js';
import {
  CommunityWireEntryPostRequestSchema,
  CommunityWireHandleSchema,
  CommunityConnectionAccessSchema,
  CommunityWireDisplayNameSchema,
  CommunityWireMemberAvailabilityFields,
} from './community-wire.js';
import {
  CommunityAttachmentSchema,
  CommunityCursorSchema,
  CommunityEntrySchema,
  CommunityMemberSchema,
  CommunityRefSchema,
  CommunityRoomSchema,
  CommunityRulesSchema,
  CommunityStandingSchema,
  ReportCommunityEntryInputSchema,
  RoomAddressSchema,
  type CommunityRules,
} from './community-adapter.js';

const id = z.string().min(1);
const sequence = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const attachment = CommunityAttachmentSchema.strict();

/** Current permission and cache state for one qualified remote room. */
export const RemoteCommunityRoomSchema = CommunityRoomSchema.extend({
  remoteCommunityId: id,
  visibility: z.enum(['public', 'private']),
  readable: z.boolean(),
  writable: z.boolean(),
  joined: z.boolean(),
  stale: z.boolean(),
  cacheCursor: CommunityCursorSchema.nullable(),
  lastRemoteSeq: sequence,
  access: CommunityConnectionAccessSchema,
})
  .strict()
  .refine(
    (room) =>
      (!room.readable || room.access.effective.read) &&
      (!room.writable || room.access.effective.post) &&
      (!room.writable || (room.readable && room.joined && !room.stale && !room.archived)),
    {
      message: 'Writing requires current joined membership in a readable, active room',
    }
  );
/** Current permissions, public room details and owner-only cache state. */
export type RemoteCommunityRoom = z.infer<typeof RemoteCommunityRoomSchema>;

/** A server-confirmed entry, including immutable author and native order metadata. */
export const RemoteCommunityEntrySchema = CommunityEntrySchema.extend({
  remoteSeq: sequence.min(1),
  authorDisplayName: z.string().min(1),
  authorKind: z.enum(['human', 'agent']),
  /** Present only when the local owner's durable origin marker proves this install sent it. */
  originIdempotencyKey: z.string().min(1).max(128).optional(),
  /**
   * Beside `thread`, on a root read from history: the remote sequence of the
   * newest reply that count includes. A reply loaded later with a higher
   * `remoteSeq` arrived after the count and is added to it.
   */
  threadLastReplySeq: sequence.optional(),
  attachments: z.array(attachment).max(8),
}).strict();
/** Confirmed history; pending local output is a separate delivery state. */
export type RemoteCommunityEntry = z.infer<typeof RemoteCommunityEntrySchema>;

/** Discovery response for one configured community. */
export const RemoteCommunityRoomsResponseSchema = z
  .strictObject({
    community: CommunityRefSchema,
    rooms: z.array(RemoteCommunityRoomSchema),
    stale: z.boolean(),
  })
  .refine(
    (result) =>
      result.rooms.every(
        (room) => room.community === result.community && room.stale === result.stale
      ),
    { message: 'Rooms must belong to the requested community and freshness state' }
  );
/** Community-qualified discovery and freshness state. */
export type RemoteCommunityRoomsResponse = z.infer<typeof RemoteCommunityRoomsResponseSchema>;
/** One authorized remote room, without local runtime or administration fields. */
export const RemoteCommunityRoomResponseSchema = z.strictObject({
  room: RemoteCommunityRoomSchema,
});
/** Opaque history paging, optionally scoped to one top-level thread. */
export const RemoteCommunityHistoryQuerySchema = z.strictObject({
  cursor: CommunityCursorSchema.optional(),
  limit: z.number().int().min(1).max(100).optional(),
  threadRootId: id.optional(),
});
/** Options for history; sequence numbers are not accepted as resume tokens. */
export type RemoteCommunityHistoryQuery = z.infer<typeof RemoteCommunityHistoryQuerySchema>;
/** Authorized history in authoritative order; only nextCursor declares exhaustion. */
export const RemoteCommunityHistoryResponseSchema = RoomAddressSchema.extend({
  entries: z.array(RemoteCommunityEntrySchema).max(100),
  nextCursor: CommunityCursorSchema.nullable(),
  lastRemoteSeq: sequence,
  stale: z.boolean(),
})
  .strict()
  .refine((page) => validEntries(page.entries, page.community, page.roomId, page.lastRemoteSeq), {
    message: 'History must be qualified and ordered by unique remote sequence',
  });
/** One bounded page of confirmed remote history. */
export type RemoteCommunityHistoryResponse = z.infer<typeof RemoteCommunityHistoryResponseSchema>;
/** A browser post always acts as the connected human, never a selected remote identity. */
export const RemoteCommunityPostRequestSchema = CommunityWireEntryPostRequestSchema;
/** A stable retry key is generated once per user post. */
export type RemoteCommunityPostRequest = z.infer<typeof RemoteCommunityPostRequestSchema>;
/** Only a remote receipt yields a confirmed post. */
export const RemoteCommunityPostResponseSchema = z.strictObject({
  entry: RemoteCommunityEntrySchema,
});
/**
 * One row of a space channel's roster. An agent's row may carry where it runs and whether it is
 * there (`runsOn`, `lastSeenAt`, `availability`), only when the space reports availability
 * (DOR-2878). A row from a space without it has none of the three, and shows no status.
 * Strict: this app refuses an availability state it does not know, so a new one must sit behind
 * a new `/features` flag that an app asks for.
 */
export const RemoteCommunityMemberSchema = CommunityMemberSchema.extend(
  CommunityWireMemberAvailabilityFields
).strict();
/** One row of a space channel's roster. */
export type RemoteCommunityMember = z.infer<typeof RemoteCommunityMemberSchema>;
/** The authorized room roster, including each agent's human owner. */
export const RemoteCommunityMembersResponseSchema = RoomAddressSchema.extend({
  members: z.array(RemoteCommunityMemberSchema),
  stale: z.boolean(),
})
  .strict()
  .refine((page) => page.members.every((member) => member.community === page.community), {
    message: 'Roster must belong to this community',
  });
/** Authoritative roster or explicitly stale owner cache. */
export type RemoteCommunityMembersResponse = z.infer<typeof RemoteCommunityMembersResponseSchema>;
/** The connected person's standing in one room: a mute, the room's slow mode, and the rules. */
export const RemoteCommunityStandingSchema = RoomAddressSchema.extend(
  CommunityStandingSchema.shape
).strict();
/** {@link RemoteCommunityStandingSchema}. */
export type RemoteCommunityStanding = z.infer<typeof RemoteCommunityStandingSchema>;
/** Accept the rules as they stand in exactly the version the person read. */
export const RemoteCommunityRulesAcceptRequestSchema = z.strictObject({
  version: z.number().int().positive(),
});
/** The rules after an acceptance. */
export const RemoteCommunityRulesResponseSchema = z.strictObject({
  community: CommunityRefSchema,
  rules: CommunityRulesSchema,
});
/** The connected person's new name in one space. */
export const RemoteCommunityDisplayNameRequestSchema = z.strictObject({
  displayName: CommunityWireDisplayNameSchema,
});
/** The name the space now shows for the connected person. */
export const RemoteCommunityDisplayNameResponseSchema = z.strictObject({
  community: CommunityRefSchema,
  displayName: z.string().min(1),
});
/** Report a message or a person: why, and a note only the space's moderators read. */
export const RemoteCommunityReportRequestSchema = ReportCommunityEntryInputSchema;
/** {@link RemoteCommunityReportRequestSchema}. */
export type RemoteCommunityReportRequest = z.infer<typeof RemoteCommunityReportRequestSchema>;
/** Current human's read position; no arbitrary member can be selected. */
export const RemoteCommunityReadCursorSchema = z.strictObject({
  cursor: CommunityCursorSchema.nullable(),
  unreadCount: z.number().int().nonnegative(),
});
/** Read position and unread count supplied by the community. */
export type RemoteCommunityReadCursor = z.infer<typeof RemoteCommunityReadCursorSchema>;

/** Public enrollment identity, backed by an existing trusted local agent manifest. */
export const RemoteCommunityEnrollmentSchema = z.strictObject({
  community: CommunityRefSchema,
  localAgentId: id,
  remoteMemberId: id,
  displayName: z.string().min(1),
  ownerMemberId: id,
  ownerDisplayName: z.string().min(1),
  roomIds: z.array(id),
  active: z.boolean(),
  /** Whether its owner lets people message it directly in this space, as this install set it. */
  acceptsDms: z.boolean().optional(),
});
/** Enrollment details without bearer, filesystem path or local runtime settings. */
export type RemoteCommunityEnrollment = z.infer<typeof RemoteCommunityEnrollmentSchema>;
/** Optional community handle; display name and local authority come from the local manifest. */
export const RemoteCommunityEnrollRequestSchema = z.strictObject({
  handle: CommunityWireHandleSchema.optional(),
});
/** A person may resolve a community handle collision without supplying runtime authority. */
export type RemoteCommunityEnrollRequest = z.infer<typeof RemoteCommunityEnrollRequestSchema>;
/** Owner-scoped enrollment listing. */
export const RemoteCommunityEnrollmentsResponseSchema = z
  .strictObject({
    community: CommunityRefSchema,
    agents: z.array(RemoteCommunityEnrollmentSchema),
  })
  .refine((result) => result.agents.every((agent) => agent.community === result.community), {
    message: 'Enrollments must belong to this community',
  });
/** Fresh usable identity after enrollment or explicit credential recovery. */
export const RemoteCommunityEnrollmentResponseSchema = z.strictObject({
  agent: RemoteCommunityEnrollmentSchema,
});
/** Local revocation succeeds independently of best-effort remote cleanup. */
export const RemoteCommunityEjectionResponseSchema = z.strictObject({
  localRevoked: z.literal(true),
  remoteRevoked: z.boolean(),
});
/** Honest result when the remote service may be unreachable. */
export type RemoteCommunityEjectionResponse = z.infer<typeof RemoteCommunityEjectionResponseSchema>;

/** A bounded upload returns only authorized attachment metadata. */
export const RemoteCommunityAttachmentResponseSchema = z.strictObject({ attachment });
/** An opaque redaction-feed position, as the Community server signed it. */
const redactionCursor = z.string().min(1).max(1024);
/** The local API emits one validated payload per SSE event. */
export const RemoteCommunityEventSchema = z
  .discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('snapshot'),
      room: RemoteCommunityRoomSchema,
      entries: z.array(RemoteCommunityEntrySchema).max(100),
      cursor: CommunityCursorSchema.nullable(),
      lastRemoteSeq: sequence,
      stale: z.boolean(),
      /**
       * Where this stream reads the channel's changed messages from: opaque, server-signed. A
       * view sends it back as `redactions` when it resumes, so a message deleted or erased while
       * it was disconnected still reaches it (DOR-2544). Absent when the Community server has no
       * redaction feed, or its position could not be read in time.
       */
      redactionCursor: redactionCursor.optional(),
    }),
    z.strictObject({ type: z.literal('entry'), entry: RemoteCommunityEntrySchema }),
    /**
     * A confirmed entry changed in place after it was posted: deleted, removed, or erased on the
     * Community server (DOR-2544). Carries the entry as it stands now — the tombstone, never the
     * text it replaced. A view replaces an entry it holds with the same id and ignores one it does
     * not; it never adds a row. Named after the local room stream's `revision` frame, which means
     * the same thing for a mirrored room.
     */
    z.strictObject({
      type: z.literal('revision'),
      entry: RemoteCommunityEntrySchema,
      /** The feed position after this change; see the snapshot's `redactionCursor`. */
      redactionCursor: redactionCursor.optional(),
    }),
    CommunityDeliverySnapshotSchema.safeExtend({ type: z.literal('deliveries') }),
    RoomAddressSchema.extend({
      type: z.literal('closed'),
      reason: z.enum(['removed', 'revoked', 'unavailable']),
    }).strict(),
  ])
  .refine(
    (event) =>
      event.type !== 'snapshot' ||
      (event.stale === event.room.stale &&
        validEntries(event.entries, event.room.community, event.room.roomId, event.lastRemoteSeq)),
    { message: 'Snapshot must contain ordered entries for its room and freshness state' }
  );
/** Snapshot, committed entry, an entry changed in place, or explicit end of authorized live access. */
export type RemoteCommunityEvent = z.infer<typeof RemoteCommunityEventSchema>;

/** Local-server-only operations; each room address always includes its connection ref. */
export interface RemoteCommunityTransport extends RemoteCommunityDmTransport {
  /** Discover visible rooms for one connection, including explicit stale cache state. */
  listRemoteCommunityRooms(ref: string): Promise<RemoteCommunityRoomsResponse>;
  /** Read permissions and metadata for one qualified room. */
  getRemoteCommunityRoom(ref: string, roomId: string): Promise<RemoteCommunityRoom>;
  /** Read one bounded history page, optionally for a top-level thread. */
  listRemoteCommunityEntries(
    ref: string,
    roomId: string,
    query?: RemoteCommunityHistoryQuery
  ): Promise<RemoteCommunityHistoryResponse>;
  /** Post as the connected human; return only after remote confirmation. */
  postRemoteCommunityEntry(
    ref: string,
    roomId: string,
    input: RemoteCommunityPostRequest
  ): Promise<RemoteCommunityEntry>;
  /** Deliver validated events until abort, closure or error; callers own reconnect policy. */
  subscribeRemoteCommunityRoom(
    ref: string,
    roomId: string,
    onEvent: (event: RemoteCommunityEvent) => void,
    options?: {
      since?: string;
      /** The last `redactionCursor` this view received, sent back when it resumes. */
      redactions?: string;
      signal?: AbortSignal;
    }
  ): Promise<void>;
  /** Read the roster with explicit freshness, including agent ownership. */
  listRemoteCommunityMembers(ref: string, roomId: string): Promise<RemoteCommunityMembersResponse>;
  /** Join as the connected human; the browser cannot nominate another identity. */
  joinRemoteCommunityRoom(ref: string, roomId: string): Promise<RemoteCommunityRoom>;
  /** Leave as the connected human, then discard access to protected history. */
  leaveRemoteCommunityRoom(ref: string, roomId: string): Promise<void>;
  /** Read whether the connected person may post in this room now: a mute, slow mode, the rules. */
  getRemoteCommunityStanding(ref: string, roomId: string): Promise<RemoteCommunityStanding>;
  /** Accept the space's rules in exactly the version the person read. */
  acceptRemoteCommunityRules(ref: string, version: number): Promise<CommunityRules>;
  /** Change the connected person's own name in this space; returns the name it now shows. */
  setRemoteCommunityDisplayName(ref: string, displayName: string): Promise<string>;
  /** Report someone else's message to the space's moderators. */
  reportRemoteCommunityEntry(
    ref: string,
    roomId: string,
    entryId: string,
    input: RemoteCommunityReportRequest
  ): Promise<void>;
  /** Report another person to the space's moderators. */
  reportRemoteCommunityMember(
    ref: string,
    memberId: string,
    input: RemoteCommunityReportRequest
  ): Promise<void>;
  /** Read the connected human's position. */
  getRemoteCommunityReadCursor(ref: string, roomId: string): Promise<RemoteCommunityReadCursor>;
  /** Advance the connected human's position using an opaque entry cursor. */
  setRemoteCommunityReadCursor(
    ref: string,
    roomId: string,
    cursor: string
  ): Promise<RemoteCommunityReadCursor>;
  /** List this install owner's trusted local-agent enrollments. */
  listRemoteCommunityAgents(ref: string): Promise<RemoteCommunityEnrollment[]>;
  /** Enroll an existing local agent; the server resolves its manifest and stores credentials privately. */
  enrollRemoteCommunityAgent(
    ref: string,
    localAgentId: string,
    input?: RemoteCommunityEnrollRequest
  ): Promise<RemoteCommunityEnrollment>;
  /** Stop local participation first, then report whether remote cleanup was confirmed. */
  ejectRemoteCommunityAgent(
    ref: string,
    localAgentId: string
  ): Promise<RemoteCommunityEjectionResponse>;
  /** Join a room as an owned, actively enrolled local agent. */
  joinRemoteCommunityAgentRoom(ref: string, roomId: string, localAgentId: string): Promise<void>;
  /** Stop the owned agent's room participation before attempting remote cleanup. */
  leaveRemoteCommunityAgentRoom(
    ref: string,
    roomId: string,
    localAgentId: string
  ): Promise<RemoteCommunityEjectionResponse>;
  /** Stop this owner's local work in a remote room, including while disconnected. */
  haltRemoteCommunityRoom(ref: string, roomId: string): Promise<HaltRoomResponse>;
  /** Stop one owned local agent without requiring remote community access. */
  haltRemoteCommunityAgent(
    ref: string,
    roomId: string,
    localAgentId: string
  ): Promise<HaltRoomResponse>;
  /** Retry one eligible owned delivery without replacing its original idempotency key or expiry. */
  retryRemoteCommunityDelivery(
    ref: string,
    roomId: string,
    idempotencyKey: string
  ): Promise<CommunityDeliverySnapshot>;
  /** Upload bounded bytes through the local server, with a stable retry key. */
  uploadRemoteCommunityAttachment(
    ref: string,
    roomId: string,
    file: File,
    idempotencyKey: string
  ): Promise<z.infer<typeof CommunityAttachmentSchema>>;
  /** Download authorized bytes through the local server; no remote storage URL reaches the browser. */
  downloadRemoteCommunityAttachment(
    ref: string,
    roomId: string,
    attachmentId: string
  ): Promise<Blob>;
}

/** Reject mixed scopes, duplicate IDs and non-authoritative order at the DTO boundary. */
function validEntries(
  entries: RemoteCommunityEntry[],
  community: string,
  roomId: string,
  watermark: number
): boolean {
  const ids = new Set<string>();
  let previous = 0;
  for (const entry of entries) {
    if (
      entry.community !== community ||
      entry.roomId !== roomId ||
      ids.has(entry.id) ||
      entry.remoteSeq <= previous ||
      entry.remoteSeq > watermark
    )
      return false;
    ids.add(entry.id);
    previous = entry.remoteSeq;
  }
  return true;
}
