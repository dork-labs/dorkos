/**
 * Imports native remote room streams and explicitly dispatches only fresh,
 * authorized external-human entries.
 *
 * @module services/communities/remote/remote-room-subscription-bridge
 */
import {
  CommunityEntrySchema,
  type CommunityEntry,
  type CommunityRef,
} from '@dorkos/shared/community-adapter';
import { logRefusal } from '../../observability/refusals.js';
import { RoomError } from '../../rooms/room-errors.js';
import type { RoomService } from '../../rooms/room-service.js';
import { mirrorOwnerRoomViewer } from '../../core/member-checks/member-gate.js';
import type { CommunityAgentEnrollmentStore } from './agent-enrollment-store.js';
import type { CommunityOutboxStore } from './community-outbox-store.js';
import { RemoteMirrorStore, type MirrorRoomInput, type NativeMirrorEntry } from './mirror-store.js';
import { vouchOwnerSpaceEntry } from '../../rooms/limits/space-teammates.js';
import { TeammateWakes } from './wake/teammate-wakes.js';
import { SpaceDispatchAddressing } from './wake/dispatch-addressing.js';
import type { RemoteWakeGate } from './wake/wake-policy.js';
import { RECONNECT_FRESH_MS } from './subscription/reconnect-timing.js';

/** One native entry after the adapter has retained its wire sequence and author kind. */
export interface RemoteLiveEntry {
  entry: CommunityEntry;
  remoteSeq: number;
  /** Remote identity metadata is provenance only, never local authority. */
  author: { memberId: string; displayName: string; kind: 'human' | 'agent' | 'system' };
  /** Server timestamp used only as a conservative reconnect freshness bound. */
  serverCreatedAt: string;
  /** Owner-authorized exact post key retained from the native wire, never inferred. */
  originIdempotencyKey?: string;
}

/**
 * Native subscription frames after the adapter classified replay separately
 * from a newly committed event. The generic port deliberately cannot infer
 * that distinction from an opaque cursor, so this bridge never guesses it.
 */
export type RemoteSubscriptionFrame =
  | { type: 'snapshot'; entries: readonly RemoteLiveEntry[] }
  | { type: 'replay'; entries: readonly RemoteLiveEntry[] }
  | {
      type: 'live';
      entry: RemoteLiveEntry;
      reconnect: boolean;
      wasActiveBeforeDisconnect: boolean;
      readOnly: boolean;
    };

/** Resolve an enrolled local manifest id to its existing local room author id. */
export interface LocalAgentAuthorResolver {
  (localAgentId: string): string | null;
}

/** Cancels only remote delivery already in flight for a local Stop or revocation target. */
export interface CommunityOutboxInFlightAborter {
  abortForRoom(
    communityRef: MirrorRoomInput['communityRef'],
    remoteRoomId: string,
    ownerAuthorId: string
  ): void;
  abortForAgent(
    communityRef: MirrorRoomInput['communityRef'],
    localAgentId: string,
    ownerAuthorId: string
  ): void;
  abortForAgentInRoom?(
    communityRef: MirrorRoomInput['communityRef'],
    remoteRoomId: string,
    localAgentId: string,
    ownerAuthorId: string
  ): void;
  /** Stop durable unsent work and abort its matching network operation together. */
  stopForAgent?(
    communityRef: MirrorRoomInput['communityRef'],
    localAgentId: string,
    ownerAuthorId: string
  ): void;
  stopForAgentInRoom?(
    communityRef: MirrorRoomInput['communityRef'],
    remoteRoomId: string,
    localAgentId: string,
    ownerAuthorId: string
  ): void;
}

/** Server-only bridge from a native remote stream into the existing room dispatcher. */
export class RemoteRoomSubscriptionBridge {
  private readonly dispatchesSinceBoot = new Map<string, number>();
  private wakeGate: RemoteWakeGate | undefined;
  private readonly teammates: TeammateWakes;
  private readonly addressing: SpaceDispatchAddressing;

  constructor(
    private readonly mirrors: RemoteMirrorStore,
    private readonly service: RoomService,
    private readonly enrollments: CommunityAgentEnrollmentStore,
    private readonly resolveLocalAgentAuthor: LocalAgentAuthorResolver,
    private readonly now: () => number = () => Date.now(),
    private readonly outbox?: CommunityOutboxStore,
    private readonly outboxAborter?: CommunityOutboxInFlightAborter,
    /**
     * Whether a message in this space may start a local agent's turn right
     * now: `spaceReachable(ref)` (spec `official-community-space` D5). While
     * spaces are off (DOR-2740) only the official space answers yes; every
     * other space's messages are still mirrored, so nothing is lost, but no
     * agent here is woken by a space the person can no longer see or stop.
     * Read per message, so turning spaces back on resumes without a restart.
     */
    private readonly dispatchEnabled: (communityRef: CommunityRef) => boolean = () => true
  ) {
    this.teammates = new TeammateWakes(now);
    this.addressing = new SpaceDispatchAddressing(mirrors, enrollments, resolveLocalAgentAuthor);
  }

  /**
   * Hold every space message to the owner's "who may wake my agents" setting (spec
   * `official-community-space` D9). Set once at boot, beside construction; a bridge with no
   * gate wakes on any member's mention, which was the only behaviour before the setting existed.
   *
   * @param gate - Answers whether one author may wake this owner's agents in one space.
   */
  useWakeGate(gate: RemoteWakeGate): void {
    this.wakeGate = gate;
  }

  /**
   * Consume native classified stream frames. Snapshots and gap-free replay are
   * cache-only; only an explicitly fresh live frame can reach the dispatcher.
   */
  async consume(
    room: MirrorRoomInput,
    frames: AsyncIterable<RemoteSubscriptionFrame>
  ): Promise<void> {
    for await (const frame of frames) {
      if (frame.type === 'snapshot' || frame.type === 'replay') {
        this.importSnapshot(room, frame.entries);
        continue;
      }
      this.importLive(room, frame.entry, {
        reconnect: frame.reconnect,
        wasActiveBeforeDisconnect: frame.wasActiveBeforeDisconnect,
        readOnly: frame.readOnly,
      });
    }
  }

  /** Import snapshot/history state only. Durable replay is deliberately never a trigger. */
  importSnapshot(room: MirrorRoomInput, entries: readonly RemoteLiveEntry[]): void {
    // A snapshot is cache data, never a directory authorization transition.
    // In particular it cannot turn a revoked or stale persisted mirror back
    // into an authorized one merely because an old subscription delivered late.
    const cached = this.mirrors.cachedRoomForImport(
      room.communityRef,
      room.remoteRoomId,
      room.ownerAuthorId
    );
    if (cached === null) return;
    if (cached === undefined) this.localRoom(room);
    this.mirrors.importEntries(
      room.communityRef,
      room.remoteRoomId,
      entries.map((entry) => this.nativeEntry(room, entry))
    );
    for (const entry of entries) this.reconcileAuthenticatedOrigin(room, entry);
  }

  /** Import one fresh live event, dispatching it at most once when every trust gate holds. */
  importLive(
    room: MirrorRoomInput,
    event: RemoteLiveEntry,
    opts: { reconnect: boolean; wasActiveBeforeDisconnect: boolean; readOnly: boolean }
  ): void {
    // Check before `ensureRoom` refreshes the cache directory. A stale/revoked
    // row is allowed to remain readable under its narrow policy, never renewed
    // merely because an old stream frame arrives.
    if (
      !this.mirrors.isAddressActivelyAuthorized(
        room.communityRef,
        room.remoteRoomId,
        room.ownerAuthorId
      )
    ) {
      return;
    }
    // A live stream is opened only after runtime directory authorization. It
    // may outlive a scoped ejection, so it must never recreate or refresh that
    // mirror from the stale stream descriptor.
    const local = this.mirrors.cachedRoomForImport(
      room.communityRef,
      room.remoteRoomId,
      room.ownerAuthorId
    );
    if (local === null) return;
    const target = local ?? this.localRoom(room);
    const [saved] = this.mirrors.importEntries(room.communityRef, room.remoteRoomId, [
      this.nativeEntry(room, event),
    ]);
    if (this.reconcileAuthenticatedOrigin(room, event)) return;
    if (!saved || opts.readOnly) return;
    if (
      this.outbox?.confirmByRemoteEntry(
        room.communityRef,
        room.remoteRoomId,
        room.ownerAuthorId,
        event.entry.id
      )
    ) {
      return;
    }
    if (event.author.kind !== 'human') return;
    // A teammate is anyone in the space but this install's owner (DOR-2955). Only the owner's own
    // posts are vouched for; the rooms dispatcher holds every other space post to the teammate
    // rules, so a post this misses fails closed. No gate, no owner.
    const owner =
      this.wakeGate?.isOwnerPost?.(room.communityRef, room.ownerAuthorId, event.author.memberId) ===
      true;
    if (owner) vouchOwnerSpaceEntry(saved.id);
    // Before the claim, so a message the owner's setting holds back is never recorded as
    // dispatched and stays ordinary history (spec `official-community-space` D9). A channel the
    // owner answers in (D11) is the one exception, and it pays for each wake from its budget.
    const wakes =
      !this.wakeGate ||
      this.wakeGate.wakes(room.communityRef, room.ownerAuthorId, event.author.memberId);
    const answering =
      this.wakeGate?.answersIn?.(room.communityRef, room.ownerAuthorId, room.title) === true;
    if (!wakes && !answering) return;
    if (
      opts.reconnect &&
      !this.isFreshReconnect(event.serverCreatedAt, opts.wasActiveBeforeDisconnect)
    ) {
      return;
    }
    // The persisted cache state is the final authorization answer immediately
    // before dispatch; revocation and a stale owner grant therefore fail closed.
    if (!this.mirrors.isActivelyAuthorized(target.id, room.ownerAuthorId)) return;
    // Unclaimed on purpose: only a fresh live frame dispatches, so a message
    // that arrived while spaces were off never starts a turn later either.
    if (!this.dispatchEnabled(room.communityRef)) return;
    let dispatchEntry = this.addressing.dispatchEntry(target.id, room, saved);
    // A direct message (DOR-2955) needs no mention: every person's post in it is to its agent,
    // through the same gate, budget and teammate rules as a mention.
    if (room.kind === 'dm')
      dispatchEntry = this.addressing.answerInEntry(target.id, room, dispatchEntry);
    // Past here without a mention the setting allows only in an answer-in channel: every other
    // connection keeps the mention rule exactly as it was. A message removed before it was cached
    // is stored as it stands now, with nothing to answer.
    const answerIn = !wakes || !dispatchEntry.mentions.length;
    if (answerIn) {
      if (!answering || !saved.body.text.trim()) return;
      dispatchEntry = this.addressing.answerInEntry(target.id, room, dispatchEntry);
      if (!dispatchEntry.mentions.length) return;
    }
    if (
      !this.mirrors.claimRemoteDispatch(
        room.communityRef,
        room.remoteRoomId,
        event.entry.id,
        new Date(this.now()).toISOString()
      )
    ) {
      return;
    }
    // The card limit (DOR-2956): once teammates' turns this month cost what the owner allowed for
    // this space, a teammate's post wakes nobody. Claimed first, so it never starts a turn later.
    if (
      !owner &&
      this.wakeGate?.withinTeammateSpend?.(room.communityRef, room.ownerAuthorId) === false
    ) {
      logRefusal('[RemoteRoomSubscriptionBridge] teammate limit reached; post kept as history', {
        reason: 'teammate_spend_limit',
        visibility: 'silent',
        entryId: saved.id,
        detail: { communityRef: room.communityRef },
      });
      return;
    }
    // Paid for only once the claim is won, so a post that reaches this bridge twice (one stream
    // per enrolled agent, or a frame repeated after a reconnect) is charged once. A post past the
    // budget stays claimed: it is handled, with no turn, and never starts one later.
    //
    // ONE budget per person and per channel (DOR-2955): a teammate's every wake pays from it,
    // whether their post named the agent or landed in a channel the owner answers in, and so does
    // the owner's own answer-in post, as before. Two budgets would give each person twice the
    // wakes. It is the space's answer-in budget; a gate without one falls back to this bridge's,
    // which holds the same numbers.
    if (!owner || answerIn) {
      const paid = this.wakeGate?.takeAnswerInWake
        ? this.wakeGate.takeAnswerInWake(
            room.communityRef,
            room.ownerAuthorId,
            room.title,
            event.author.memberId
          )
        : this.teammates.take(
            `${room.communityRef}\0${room.ownerAuthorId}`,
            room.remoteRoomId,
            event.author.memberId
          );
      if (!paid) {
        // Ids only, never a name or a body: what an operator watching a flood needs.
        logRefusal('[RemoteRoomSubscriptionBridge] wake budget spent; post kept as history', {
          reason: 'space_wake_budget',
          visibility: 'silent',
          entryId: saved.id,
          detail: { communityRef: room.communityRef, teammate: !owner },
        });
        return;
      }
    }
    this.service.dispatchImportedRemoteEntry(target.id, dispatchEntry);
    const dispatchKey = `${room.communityRef}:${room.ownerAuthorId}:${room.remoteRoomId}`;
    this.dispatchesSinceBoot.set(dispatchKey, (this.dispatchesSinceBoot.get(dispatchKey) ?? 0) + 1);
  }

  /** Bind a server-authenticated agent wire key only to its active owner-qualified enrollment. */
  private reconcileAuthenticatedOrigin(room: MirrorRoomInput, event: RemoteLiveEntry): boolean {
    if (!event.originIdempotencyKey || event.author.kind !== 'agent') return false;
    const outbox = this.outbox;
    if (!outbox) return false;
    const item = outbox.deliveryForOwner(
      room.communityRef,
      room.remoteRoomId,
      room.ownerAuthorId,
      event.originIdempotencyKey
    );
    if (!item || item.state !== 'pending') return false;
    const enrollment = this.enrollments.findRemoteMember(
      room.communityRef,
      item.localAgentId,
      room.ownerAuthorId
    );
    if (enrollment?.remoteMemberId !== event.author.memberId) return false;
    outbox.recordOrigin({
      communityRef: room.communityRef,
      remoteRoomId: room.remoteRoomId,
      ownerAuthorId: room.ownerAuthorId,
      remoteEntryId: event.entry.id,
      idempotencyKey: event.originIdempotencyKey,
    });
    outbox.confirm(item.id, event.entry.id);
    return true;
  }

  /**
   * Revoke locally before remote cleanup, then stop every held or running turn
   * that this enrollment could have started. A native lifecycle caller awaits
   * this before attempting its best-effort remote ejection.
   */
  async revokeEnrollment(
    communityRef: MirrorRoomInput['communityRef'],
    localAgentId: string,
    ownerAuthorId: string,
    formerAuthorId?: string | null
  ): Promise<void> {
    const authorId = formerAuthorId ?? this.resolveLocalAgentAuthor(localAgentId);
    this.enrollments.revoke(communityRef, localAgentId, ownerAuthorId);
    if (authorId) this.mirrors.revokeAgentAccess(communityRef, ownerAuthorId, authorId);
    if (this.outboxAborter?.stopForAgent) {
      this.outboxAborter.stopForAgent(communityRef, localAgentId, ownerAuthorId);
    } else {
      this.outbox?.stopForAgent(communityRef, localAgentId, ownerAuthorId);
      this.outboxAborter?.abortForAgent(communityRef, localAgentId, ownerAuthorId);
    }
    if (!authorId) return;
    const stops = this.mirrors
      .roomIdsForOwner(communityRef, ownerAuthorId)
      .map((localRoomId) => this.stopAgentForRevocation(localRoomId, authorId, ownerAuthorId));
    await Promise.all(stops);
    this.mirrors.removeAgentMembership(communityRef, ownerAuthorId, authorId);
  }

  /** Revoke every local authority derived from one rejected owner connection grant. */
  async revokeConnection(
    communityRef: MirrorRoomInput['communityRef'],
    ownerAuthorId: string
  ): Promise<void> {
    const enrollments = [...this.enrollments.activeForOwner(communityRef, ownerAuthorId)];
    this.mirrors.revoke(communityRef, ownerAuthorId);
    try {
      await Promise.all(
        enrollments.map((enrollment) =>
          this.revokeEnrollment(communityRef, enrollment.localAgentId, ownerAuthorId)
        )
      );
    } finally {
      // After the halts, since a halt needs its room, and even when one fails: a revoked mirror
      // can no longer learn of a later deletion or erasure, so its content must not stay.
      this.mirrors.purgeRevoked(communityRef, ownerAuthorId);
    }
  }

  /**
   * Revoke rooms an authoritative enrolled-agent directory no longer returns,
   * and stop every local turn and queued delivery that those grants enabled.
   */
  async revokeAbsentRooms(
    communityRef: MirrorRoomInput['communityRef'],
    ownerAuthorId: string,
    allowedRemoteRoomIds: ReadonlySet<string>
  ): Promise<void> {
    const revoked = this.mirrors.revokeAbsentRooms(
      communityRef,
      ownerAuthorId,
      allowedRemoteRoomIds
    );
    try {
      await this.stopRevokedRooms(communityRef, ownerAuthorId, revoked);
    } finally {
      // After the halts, and even when one fails; see revokeConnection.
      if (revoked.length) this.mirrors.purgeRevoked(communityRef, ownerAuthorId);
    }
  }

  /** Stop queued delivery and every local turn in rooms that were just revoked. */
  private async stopRevokedRooms(
    communityRef: MirrorRoomInput['communityRef'],
    ownerAuthorId: string,
    revoked: readonly { localRoomId: string; remoteRoomId: string }[]
  ): Promise<void> {
    await Promise.all(
      revoked.flatMap(({ localRoomId, remoteRoomId }) => {
        this.outbox?.stopForRoom(communityRef, remoteRoomId, ownerAuthorId);
        this.outboxAborter?.abortForRoom(communityRef, remoteRoomId, ownerAuthorId);
        return this.enrollments
          .activeLocalAgentIds(communityRef, ownerAuthorId)
          .flatMap((localAgentId) => {
            const authorId = this.resolveLocalAgentAuthor(localAgentId);
            return authorId ? [this.halt(localRoomId, authorId, 'revoked')] : [];
          });
      })
    );
  }

  /**
   * Stop one agent's turn in a mirror during a revocation. A mirror revoked a moment ago is
   * unreadable to its owner too, so the ordinary Stop would refuse it as missing and the turn
   * would keep running (DOR-2339); only the revocation itself may stop it without seeing it.
   *
   * Membership is per room, so the owner can hold readable mirrors this agent never joined.
   * Nothing runs for it there, so those answer `0` rather than failing the whole revocation.
   */
  private async stopAgentForRevocation(
    localRoomId: string,
    authorId: string,
    ownerAuthorId: string
  ): Promise<number> {
    if (this.mirrors.isRevokedMirrorOf(localRoomId, ownerAuthorId)) {
      return this.halt(localRoomId, authorId, 'revoked');
    }
    try {
      return await this.halt(localRoomId, authorId);
    } catch (error) {
      if (error instanceof RoomError && error.code === 'MEMBER_NOT_FOUND') return 0;
      throw error;
    }
  }

  /**
   * Stop one agent's turn in a mirror (member checks G8a), as a viewer with no powers for the
   * owner the mirror store recorded for the room's connection: never an owner read, never the
   * caller's or an event's word. A room the store mirrors for nobody is refused as missing.
   *
   * @param localRoomId - The mirror's local room.
   * @param authorId - The agent to stop.
   * @param revoked - `'revoked'` for the revocation's own stop in a mirror it just revoked.
   */
  private async halt(localRoomId: string, authorId: string, revoked?: 'revoked'): Promise<number> {
    const connection = this.mirrors.connectionOf(localRoomId);
    if (!connection) throw new RoomError('ROOM_NOT_FOUND', 'No such room');
    const owner = mirrorOwnerRoomViewer(connection);
    if (revoked) return this.service.haltAgentInRevokedMirror(localRoomId, authorId, owner);
    return this.service.haltAgent(localRoomId, authorId, owner);
  }

  /** Apply a successful owner-qualified room discovery before any stream frame can dispatch. */
  authorizeRoom(room: MirrorRoomInput): void {
    this.mirrors.ensureRoom(room);
  }

  /** Count successful inbound dispatch claims for one owner-qualified stream since this process booted. */
  dispatchCount(
    communityRef: MirrorRoomInput['communityRef'],
    remoteRoomId: string,
    ownerAuthorId: string
  ): number {
    return this.dispatchesSinceBoot.get(`${communityRef}:${ownerAuthorId}:${remoteRoomId}`) ?? 0;
  }

  /** Mark cached rooms stale after the owner-qualified background stream becomes unavailable. */
  markStale(communityRef: MirrorRoomInput['communityRef'], ownerAuthorId: string): void {
    this.mirrors.markStale(communityRef, ownerAuthorId);
  }

  /** Stop all locally enrolled agents in one qualified mirror without network access. */
  async haltRoom(
    communityRef: MirrorRoomInput['communityRef'],
    remoteRoomId: string,
    ownerAuthorId: string
  ): Promise<number> {
    const localRoomId = this.mirrors.localRoomIdForOwner(communityRef, remoteRoomId, ownerAuthorId);
    if (!localRoomId) return 0;
    this.outbox?.stopForRoom(communityRef, remoteRoomId, ownerAuthorId);
    this.outboxAborter?.abortForRoom(communityRef, remoteRoomId, ownerAuthorId);
    const stops = await Promise.all(
      this.enrollments.activeLocalAgentIds(communityRef, ownerAuthorId).flatMap((localAgentId) => {
        const authorId = this.resolveLocalAgentAuthor(localAgentId);
        return authorId ? [this.halt(localRoomId, authorId)] : [];
      })
    );
    return stops.reduce((total, stopped) => total + stopped, 0);
  }

  /** Stop one enrolled agent only in one qualified mirror. */
  async haltRoomAgent(
    communityRef: MirrorRoomInput['communityRef'],
    remoteRoomId: string,
    localAgentId: string,
    ownerAuthorId: string
  ): Promise<number> {
    const authorId = this.resolveLocalAgentAuthor(localAgentId);
    const localRoomId = this.mirrors.localRoomIdForOwner(communityRef, remoteRoomId, ownerAuthorId);
    if (
      !authorId ||
      !localRoomId ||
      this.mirrors.canRead(localRoomId, authorId) !== true ||
      !this.enrollments.findRemoteMember(communityRef, localAgentId, ownerAuthorId)
    ) {
      return 0;
    }
    if (this.outboxAborter?.stopForAgentInRoom) {
      this.outboxAborter.stopForAgentInRoom(
        communityRef,
        remoteRoomId,
        localAgentId,
        ownerAuthorId
      );
    } else {
      this.outbox?.stopForAgentInRoom(communityRef, remoteRoomId, localAgentId, ownerAuthorId);
      this.outboxAborter?.abortForAgentInRoom?.(
        communityRef,
        remoteRoomId,
        localAgentId,
        ownerAuthorId
      );
    }
    return this.halt(localRoomId, authorId);
  }

  /**
   * Fence one enrolled agent's local state after remote membership removal.
   * It touches only this qualified mirror, preserving other room memberships
   * and other agents' pending delivery.
   */
  async leaveRoom(
    communityRef: MirrorRoomInput['communityRef'],
    remoteRoomId: string,
    localAgentId: string,
    ownerAuthorId: string
  ): Promise<number> {
    const authorId = this.resolveLocalAgentAuthor(localAgentId);
    const localRoomId = this.mirrors.localRoomIdForOwner(communityRef, remoteRoomId, ownerAuthorId);
    if (
      !authorId ||
      !localRoomId ||
      !this.enrollments.findRemoteMember(communityRef, localAgentId, ownerAuthorId)
    ) {
      return 0;
    }
    const wasAuthorized = this.mirrors.canRead(localRoomId, authorId) === true;
    this.mirrors.revokeRoomAgentAccess(communityRef, remoteRoomId, ownerAuthorId, authorId);
    if (this.outboxAborter?.stopForAgentInRoom) {
      this.outboxAborter.stopForAgentInRoom(
        communityRef,
        remoteRoomId,
        localAgentId,
        ownerAuthorId
      );
    } else {
      this.outbox?.stopForAgentInRoom(communityRef, remoteRoomId, localAgentId, ownerAuthorId);
      this.outboxAborter?.abortForAgentInRoom?.(
        communityRef,
        remoteRoomId,
        localAgentId,
        ownerAuthorId
      );
    }
    const stopped = wasAuthorized ? await this.halt(localRoomId, authorId) : 0;
    this.mirrors.removeRoomAgentMembership(communityRef, remoteRoomId, ownerAuthorId, authorId);
    return stopped;
  }

  /** Stop one enrolled local agent in every persisted mirror for this connection. */
  async haltAgent(
    communityRef: MirrorRoomInput['communityRef'],
    localAgentId: string,
    ownerAuthorId: string
  ): Promise<number> {
    const authorId = this.resolveLocalAgentAuthor(localAgentId);
    if (!authorId || !this.enrollments.findRemoteMember(communityRef, localAgentId, ownerAuthorId))
      return 0;
    this.outbox?.stopForAgent(communityRef, localAgentId, ownerAuthorId);
    this.outboxAborter?.abortForAgent(communityRef, localAgentId, ownerAuthorId);
    const stops = await Promise.all(
      this.mirrors
        .roomIdsForOwner(communityRef, ownerAuthorId)
        .map((roomId) => this.halt(roomId, authorId))
    );
    return stops.reduce((total, stopped) => total + stopped, 0);
  }

  private localRoom(room: MirrorRoomInput) {
    return this.mirrors.ensureRoom(room);
  }

  private isFreshReconnect(serverCreatedAt: string, wasActiveBeforeDisconnect: boolean): boolean {
    if (!wasActiveBeforeDisconnect) return false;
    const createdAt = Date.parse(serverCreatedAt);
    const age = this.now() - createdAt;
    return Number.isFinite(age) && age >= 0 && age <= RECONNECT_FRESH_MS;
  }

  private nativeEntry(room: MirrorRoomInput, event: RemoteLiveEntry): NativeMirrorEntry {
    // Parse before persisting or dispatching so a mutable native projection
    // cannot alter the mentions the dispatcher already evaluated.
    const entry = CommunityEntrySchema.parse(event.entry);
    return {
      entry,
      remoteSeq: event.remoteSeq,
      author: {
        memberId: event.author.memberId,
        displayName: event.author.displayName,
        kind: event.author.kind,
      },
    };
  }
}
