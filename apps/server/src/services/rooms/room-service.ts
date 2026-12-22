/**
 * Room orchestration: create, join, post, read cursor, thread replies.
 *
 * The service owns the rules a room has that the tables cannot state — a reply
 * may not hang off another reply, a channel slug is unique while it is
 * live — and it publishes what happened to the two streams a room fans out on:
 * its own SSE stream for entries and signals, the global `/api/events` stream
 * for lifecycle. Membership lives next door in `room-roster.ts`, and turning a
 * committed post into agent replies lives in `room-trigger.ts`.
 *
 * **This class is the domain's front door and nothing else** (DOR-1697). Every
 * rule it used to hold inline now lives in a collaborator beside it, built
 * once from the shared {@link RoomCore} and reached through the method that
 * always named it. The public surface did not move: what routes, tools, the
 * community adapter and the tests call is exactly what they called before.
 * Each group of delegations below names the module that owns those rules,
 * and they sit in three folders beside this file: `service/` (the shared
 * machinery — the state, the wiring, and who may see or change a room),
 * `manage/` (a room, its people, and the turns running in it), and
 * `messages/` (what is said in one, and how it is read back).
 *
 * @module server/services/rooms/room-service
 */
import type { RoomLine, RoomSlotSeat } from '../runs/index.js';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import type { ReseatOptions } from '@dorkos/shared/room-schemas';
import { RoomSeatMessages } from './handoff/seat-messages.js';
import type { RoomSeatMessageFactory } from './handoff/seat-message-types.js';
import type { RoomHandoffs } from './handoff/room-handoff.js';
import { roomTeamOf } from './handoff/seat-stand-in.js';
import type { RoomTurnControl } from './manage/room-turn-control.js';
import type { DbTransaction } from '@dorkos/db';
import type { ResponseMode } from '@dorkos/shared/mesh-schemas';
import type { SignalType } from '@dorkos/shared/relay-schemas';
import type {
  CanvasDocument,
  CreateRoomRequest,
  Room,
  RoomEntry,
  RoomEntryBody,
  RoomEntryListResponse,
  RoomEntryReaction,
  RoomEvent,
  RoomKind,
  RoomMember,
  RoomFileChangeEvent,
  RoomMergeEvent,
  RoomMoment,
  RoomPresencePayload,
  RoomReactionEvent,
  RoomRevisionEvent,
  RoomRosterEntry,
  RoomSessionBinding,
  RoomSummary,
  RoomWithRoster,
  ThreadSummary,
  UpdateRoomRequest,
} from '@dorkos/shared/room-schemas';
import type { RoomExportLine } from '@dorkos/shared/room-export-schemas';
import { nameForAgents } from './room-context.js';
import type { AuthorRecord, AuthorRegistry } from './author-registry.js';
import type { CreateBridgedRoomRequest } from './manage/room-bridge-create.js';
import type { RebridgeRequest } from './manage/room-bridge-lifecycle.js';
import type { ChannelSeat } from './manage/departed-seat-store.js';
import type { DepartedAgentsDrop } from './manage/room-departures.js';
import type { ActiveClaimView, HeldView } from './room-claims.js';
import { createRoomCollaborators, type RoomCollaborators } from './service/room-collaborators.js';
import type { RoomCanvasService } from './canvas/room-canvas-service.js';
import type { RoomFollowService } from './follow/room-follow-service.js';
import {
  postAuthorBound,
  type PersonPostBound,
  type RoomExternalPostInput,
} from './messages/room-entry-writer.js';
import type {
  MemberRoomMatch,
  MemberRoomSummary,
  RoomDetail,
  FindMemberRoomsFilter,
} from './manage/room-member-directory.js';
import type { RoomPostInput, RoomPosting } from './messages/room-posting.js';
import type { RoomSignalListener } from './service/room-publisher.js';
import type { AddMemberInput } from './room-roster.js';
import type {
  OpenedRoom,
  PostedEntry,
  RoomSearchScope,
  RoomServiceDeps,
} from './service/room-service-deps.js';
import type { RoomBroadcaster } from './room-stream.js';
import type { RoomTriggerDispatcher } from './room-trigger.js';
import type { MirrorOwnerRoomViewer, RoomViewer } from '../core/member-checks/member-gate.js';
import { roomWorkSpace } from './service/room-author-facts.js';
import { postAuthorViewer, withOperator, type StopViewer } from './service/facade-viewers.js';
import type { Bridged, ReseatAgentArgs, ReseatOptionsArgs } from './service/facade-viewers.js';

/** The viewer for a post the rooms write as its own author; see `service/facade-viewers.ts`. */
export { postAuthorViewer };
// Re-exported so every importer keeps resolving what it did before the split (DOR-1697);
// each symbol now lives in the module that owns the rule it belongs to.
export type {
  PostTrigger,
  OpenedRoom,
  PostedEntry,
  RoomEntryIndexer,
  RoomMessageFinder,
  RoomMirrorAccess,
  RoomMirrorWritePolicy,
  RoomSearchScope,
  RoomServiceDeps,
} from './service/room-service-deps.js';
export type { CreateBridgedRoomRequest } from './manage/room-bridge-create.js';
export type { RebridgeRequest } from './manage/room-bridge-lifecycle.js';
export type { RoomExternalPostInput } from './messages/room-entry-writer.js';
export type { RoomPostInput } from './messages/room-posting.js';
export type { RoomSignalListener } from './service/room-publisher.js';
export { HISTORY_PAGE_MAX } from './messages/room-reads.js';
export {
  FIND_ROOMS_MAX,
  MEMBER_ROOMS_PAGE_MAX,
  normalizeMemberHandle,
  normalizeRoomNameNeedle,
  type FindMemberRoomsFilter,
  type MemberRoomMatch,
  type MemberRoomSummary,
  type RoomDetail,
  type RoomMemberSummary,
} from './manage/room-member-directory.js';

/** Orchestration over the store, the roster, the author registry and the streams. */
export class RoomService {
  private readonly parts: RoomCollaborators;
  /**
   * The trigger dispatcher this service drives.
   *
   * Held at the door rather than only inside the collaborators that use it,
   * because it is this domain's one piece of live in-memory state — the claim
   * map — and the suites that drive a turn reach it by this name.
   */
  private readonly triggers: RoomTriggerDispatcher;

  constructor(deps: RoomServiceDeps) {
    // The dispatcher writes back through THIS class, not through the modules
    // behind it: a reply has always been written by `post` and a refusal by
    // `postNotice`, and anything that wraps either — a test, a future
    // decorator — has to keep seeing them. `progress` is bound here, so the one
    // signal name presence may use is not a decision the dispatcher can get
    // wrong.
    this.parts = createRoomCollaborators(deps, {
      // An agent's reply: the post's author is the viewer that decides the room is visible.
      post: (roomId, input) =>
        this.post(roomId, postAuthorViewer(this.authorRegistry, input), input),
      postNotice: (roomId, body, cascade, replyTo, sourceKey) =>
        this.postNotice(roomId, body, cascade, replyTo, sourceKey),
      publishPresence: (roomId, authorId, presence) =>
        this.publishSignal(roomId, 'progress', authorId, presence),
    });
    // These collaborators are complete and stable once parts is constructed. Capturing their
    // identities here keeps the private inbox factory and lifecycle composition on the same
    // core, bridge store and publisher; no lazy resolution is needed.
    this.triggers = this.parts.core.triggers;
    this.createSeatMessages = (store, emit, limits) =>
      new RoomSeatMessages(this.parts.core, this.parts.publisher, store, emit, limits);
    this.follow = this.parts.follow;
    this.canvas = this.parts.canvas;
    this.handoffs = this.parts.handoffs;
    this.authorRegistry = this.parts.core.authors;
    this.stream = this.parts.core.broadcaster;
  }

  /** Build the private inbox over the same consolidated stores and publisher as this room service. */
  readonly createSeatMessages: RoomSeatMessageFactory;

  /** Close hand-off admission and owned waits; private receipt cleanup has its own owner. */
  dispose(): void {
    this.handoffs.stop();
  }

  /** The live subscription source behind `GET /api/rooms/:id/events`. */
  readonly stream: RoomBroadcaster;
  /** The author registry, for callers that need to resolve their own identity. */
  readonly authorRegistry: AuthorRegistry;

  /**
   * The name an AGENT is told for an author: the stored label, except the install's owner, who is
   * named by their profile name or "the operator" — never the registry's `'You'`, which an agent
   * reads as itself (DOR-2458). `null` when no author row carries the id.
   *
   * @param authorId - The author to name.
   */
  nameForAgents(authorId: string): string | null {
    return nameForAgents(this.parts.core, authorId);
  }
  /**
   * The room's shared canvas — the table, and the single writer that changes it. Reachable from
   * the front door because the one coalesced entry a turn writes is a room entry, and this class
   * owns the single write path into a room's log (spec `room-canvas` §3).
   */
  readonly canvas: RoomCanvasService;

  /**
   * Who is following whose browser in this room right now (spec `canvas-agent-seat` §6). Live,
   * memory-only state with no store behind it — the one part of a room forgotten on restart.
   */
  readonly follow: RoomFollowService;
  /** Each agent's seat per room, and the hand-off between them. See {@link RoomHandoffs}. */
  readonly handoffs: RoomHandoffs;
  /** Every room turn in flight right now. See {@link RoomTurnControl.listActiveClaims}. */
  listActiveClaims(): ActiveClaimView[] {
    return this.parts.turnControl.listActiveClaims();
  }
  /** Every workspace with a room turn in it. See {@link RoomTurnControl.listBusyAgentPaths}. */
  listBusyAgentPaths(): string[] {
    return this.parts.turnControl.listBusyAgentPaths();
  }
  /** One room's agent members, with paths. See {@link RoomTurnControl.listAgentMembers}. */
  listAgentMembers(roomId: string): { authorId: string; agentPath: string; displayName: string }[] {
    return this.parts.turnControl.listAgentMembers(roomId);
  }
  /** Every message waiting on a busy agent. See {@link RoomTurnControl.listHolds}. */
  listHolds(): HeldView[] {
    return this.parts.turnControl.listHolds();
  }
  /**
   * Resolve once every turn a post triggered has finished.
   *
   * A cascade is asynchronous by construction — posting returns before any
   * agent has answered — so this is how a caller waits it out without sleeping.
   */
  triggersIdle(): Promise<void> {
    return this.triggers.idle();
  }

  /**
   * Connect the turn port's room line (T10b): a held trigger is a waiting run
   * there, and the rooms domain builds its turn when it is let go.
   *
   * @param line - The run record's room line.
   * @returns The room's slots, for startup to register as admission's seat, and
   *   a way to disconnect.
   */
  connectTurnLine(line: RoomLine): { slots: RoomSlotSeat; disconnect: () => void } {
    return { slots: this.triggers.slots, disconnect: this.triggers.connect(line) };
  }
  /**
   * This agent's live turn in this room, or `undefined` when it is not mid-turn here.
   *
   * The claim map, asked directly. It is what makes a mechanical presence
   * signal honest: a face only goes on a canvas tab because a turn that is
   * really running read that document, never because an agent with no work in
   * hand called a tool. It also names the session the turn runs on, once the
   * runtime has, which the stale-post check marks (DOR-3398).
   *
   * @param roomId - The room.
   * @param authorId - The agent.
   * @returns The live turn, while a claim is held here.
   */
  activeTurn(roomId: string, authorId: string): { sessionId: string | undefined } | undefined {
    return this.triggers.activeTurnHere(roomId, authorId);
  }
  /** Stop everything running in one room. See {@link RoomTurnControl.haltRoom}. */
  haltRoom(roomId: string, viewer: RoomViewer): Promise<number> {
    return this.parts.turnControl.haltRoom(roomId, viewer);
  }
  /** Move an agent's seat to another account. See {@link RoomTurnControl.reseatAgent}. */
  reseatAgent(...[roomId, agentId, viewer, opts]: ReseatAgentArgs): Promise<{ sessionId: string }> {
    return this.parts.turnControl.reseatAgent(roomId, agentId, viewer, opts);
  }
  /** The accounts an agent's seat may move to. See {@link RoomTurnControl.reseatOptions}. */
  reseatOptions(...[roomId, agentId, viewer, opts]: ReseatOptionsArgs): Promise<ReseatOptions> {
    return this.parts.turnControl.reseatOptions(roomId, agentId, viewer, opts);
  }
  /** Stop one agent; a mirror owner's viewer only in a mirror. See {@link RoomTurnControl.haltAgent}. */
  async haltAgent(roomId: string, authorId: string, viewer: StopViewer): Promise<number> {
    this.parts.visibility.requireMirrorScope(roomId, viewer);
    return this.parts.turnControl.haltAgent(roomId, authorId, viewer);
  }
  /** Stop an agent in a revoked mirror. See {@link RoomTurnControl.haltAgentInRevokedMirror}. */
  haltAgentInRevokedMirror(roomId: string, authorId: string, viewer: MirrorOwnerRoomViewer) {
    return this.parts.turnControl.haltAgentInRevokedMirror(roomId, authorId, viewer.authorId);
  }
  /** Ask to be answered first. See {@link RoomTurnControl.promoteHold}. */
  promoteHold(roomId: string, authorId: string, viewer: RoomViewer): boolean {
    return this.parts.turnControl.promoteHold(roomId, authorId, viewer);
  }
  /** Ask one agent something the room never posted. See {@link RoomTurnControl.askAside}. */
  askAside(input: Parameters<RoomTurnControl['askAside']>[0]): Promise<void> {
    return this.parts.turnControl.askAside(input);
  }
  /** Open a channel or a DM. See {@link RoomLifecycle.createRoom}. */
  createRoom(request: CreateRoomRequest, viewer: RoomViewer): OpenedRoom {
    return this.parts.lifecycle.createRoom(request, viewer);
  }
  /** Record #team's lead, its default agent. See {@link RoomLifecycle.setLead}. */
  setLead(roomId: string, viewer: RoomViewer, authorId: string | null): Room {
    return this.parts.lifecycle.setLead(roomId, viewer, authorId);
  }
  /** Get — or open, once — a well-known channel. See {@link RoomLifecycle.ensureSystemChannel}. */
  ensureSystemChannel(
    wellKnown: string,
    seed: { slug: string; topic?: string },
    viewer: RoomViewer
  ): { room: Room; created: boolean } {
    return this.parts.lifecycle.ensureSystemChannel(wellKnown, seed, viewer);
  }
  /** Open a room for a claimed chat. See {@link RoomBridgeCreation.createBridgedRoom}. */
  createBridgedRoom(request: Bridged<CreateBridgedRoomRequest>, viewer: RoomViewer): OpenedRoom {
    return this.parts.bridgeCreation.createBridgedRoom(withOperator(request, viewer), viewer);
  }
  /** Disconnect a bridged room. See {@link RoomBridgeLifecycle.archiveBridgedRoom}. */
  archiveBridgedRoom(roomId: string, viewer: RoomViewer, opts: { reason?: string } = {}): void {
    this.parts.bridgeLifecycle.archiveBridgedRoom(roomId, viewer, opts);
  }
  /** Re-bridge a surviving chat. See {@link RoomBridgeLifecycle.rebridge}. */
  rebridge(request: Bridged<RebridgeRequest>, viewer: RoomViewer): OpenedRoom {
    return this.parts.bridgeLifecycle.rebridge(withOperator(request, viewer), viewer);
  }
  /** Bind a session adopted at bridge time. See {@link RoomBridgeLifecycle.bindAdoptedSession}. */
  bindAdoptedSession(roomId: string, agentAuthorId: string, sessionId: string): void {
    this.parts.bridgeLifecycle.bindAdoptedSession(roomId, agentAuthorId, sessionId);
  }
  /** Post a bridge's history notice. See {@link RoomBridgeLifecycle.postBridgeHistoryNotice}. */
  postBridgeHistoryNotice(roomId: string, priorSession: boolean): void {
    this.parts.bridgeLifecycle.postBridgeHistoryNotice(roomId, priorSession);
  }
  /** The rooms this viewer may list, with unread counts. See {@link RoomDirectory.listRooms}. */
  listRooms(
    viewer: RoomViewer,
    filter: { kind?: RoomKind; includeArchived?: boolean } = {}
  ): RoomSummary[] {
    return this.parts.directory.listRooms(viewer, filter);
  }
  /** Every thread this reader takes part in. See {@link RoomDirectory.listThreads}. */
  listThreads(viewer: RoomViewer, limit: number): ThreadSummary[] {
    return this.parts.directory.listThreads(viewer, limit);
  }
  /** One room with its roster. See {@link RoomDirectory.getRoom}. */
  getRoom(roomId: string, viewer: RoomViewer): RoomWithRoster | null {
    return this.parts.directory.getRoom(roomId, viewer);
  }
  /** Which session each of a room's agents answers in. See {@link RoomDirectory.listRoomSessions}. */
  listRoomSessions(roomId: string, viewer: RoomViewer): RoomSessionBinding[] {
    return this.parts.directory.listRoomSessions(roomId, viewer);
  }
  /**
   * The space the rooms' server work acts in, for a viewer a caller outside the rooms makes for
   * a named author (spec `member-checks` §8.4). It names a space; it grants nothing.
   */
  workSpace(): SpaceInCall {
    return roomWorkSpace();
  }
  /** Where a session is answering. See {@link RoomDirectory.roomLabelForSession}. */
  roomLabelForSession(sessionId: string): string | null {
    return this.parts.directory.roomLabelForSession(sessionId);
  }
  /** Patch a room, operator-only. See {@link RoomUpdates.updateRoom}. */
  updateRoom(roomId: string, viewer: RoomViewer, patch: UpdateRoomRequest): RoomWithRoster {
    return this.parts.updates.updateRoom(roomId, viewer, patch);
  }
  /** Rename or re-topic a room as an agent. See {@link RoomUpdates.updateRoomFromTool}. */
  updateRoomFromTool(
    roomId: string,
    viewer: RoomViewer,
    patch: { title?: string; topic?: string | null; leadAuthorId?: string | null }
  ): RoomWithRoster {
    return this.parts.updates.updateRoomFromTool(roomId, viewer, patch);
  }
  /** Put a channel away as an agent. See {@link RoomUpdates.archiveRoomFromTool}. */
  archiveRoomFromTool(roomId: string, viewer: RoomViewer): RoomWithRoster {
    return this.parts.updates.archiveRoomFromTool(roomId, viewer);
  }
  /** Add a member, operator-only. See {@link RoomMembership.addMember}. */
  addMember(roomId: string, viewer: RoomViewer, input: AddMemberInput): RoomRosterEntry {
    return this.parts.membership.addMember(roomId, viewer, input);
  }
  /** Add a member because an agent asked. See {@link RoomMembership.addMemberFromTool}. */
  addMemberFromTool(roomId: string, viewer: RoomViewer, input: AddMemberInput): RoomRosterEntry {
    return this.parts.membership.addMemberFromTool(roomId, viewer, input);
  }
  /** Change one membership's response mode. See {@link RoomMembership.updateMembership}. */
  updateMembership(
    roomId: string,
    viewer: RoomViewer,
    authorId: string,
    responseMode: ResponseMode
  ): RoomRosterEntry {
    return this.parts.membership.updateMembership(roomId, viewer, authorId, responseMode);
  }
  /** Remove a member, operator-only. See {@link RoomMembership.removeMember}. */
  removeMember(roomId: string, viewer: RoomViewer, authorId: string): void {
    this.parts.membership.removeMember(roomId, viewer, authorId);
  }

  /**
   * The unregister cascade (DOR-2095): take whatever agent lived at this
   * directory out of every channel, in one transaction that records each seat
   * for a possible return. Wired to `MeshCore.onUnregister`, which fires after
   * the registry row is gone — so the author rows found here fail the liveness
   * check and are dropped, while any row a registered agent still answers for
   * keeps its seats. See `RoomDepartures.drop`.
   *
   * @param agentPath - The unregistered agent's project directory.
   * @param manifestId - The unregistered agent's manifest id.
   */
  dropDepartedAgentAt(agentPath: string, manifestId: string): DepartedAgentsDrop {
    return this.parts.departures.drop(
      this.authorRegistry.agentRowsAt(agentPath).map((author) => author.id),
      manifestId
    );
  }

  /**
   * Give back the channel seats of whatever agent returned to this directory,
   * if it is the agent that left them. See `RoomDepartures.restore`.
   *
   * @param agentPath - The directory an agent was just registered at.
   */
  restoreReturningAgentAt(agentPath: string): ChannelSeat[] {
    return this.parts.departures.restore(
      this.authorRegistry.agentRowsAt(agentPath).map((author) => author.id)
    );
  }

  /** Give back every waiting seat whose agent is live again. See `RoomDepartures.restore`. */
  restoreAllReturningAgents(): ChannelSeat[] {
    return this.parts.departures.restore(this.parts.departures.listWaitingAuthorIds());
  }

  /** Drop named departed agents from every channel. See `RoomDepartures.drop`. */
  dropDepartedAgents(authorIds: readonly string[]): DepartedAgentsDrop {
    return this.parts.departures.drop(authorIds);
  }

  /** Agents on a channel roster that nobody answers for. See `RoomDepartures.listDepartedChannelAgents`. */
  listDepartedChannelAgents(): AuthorRecord[] {
    return this.parts.departures.listDepartedChannelAgents();
  }

  /** Remove a member because an agent asked. See {@link RoomMembership.removeMemberFromTool}. */
  removeMemberFromTool(roomId: string, viewer: RoomViewer, authorId: string): void {
    this.parts.membership.removeMemberFromTool(roomId, viewer, authorId);
  }
  /** Step out of a channel you are in. See {@link RoomMembership.leaveRoom}. */
  leaveRoom(roomId: string, viewer: RoomViewer): void {
    this.parts.membership.leaveRoom(roomId, viewer);
  }
  /** Advance a member's read cursor. See {@link RoomDirectory.setReadCursor}. */
  setReadCursor(roomId: string, viewer: RoomViewer, lastReadSeq: number): RoomMember {
    return this.parts.directory.setReadCursor(roomId, viewer, lastReadSeq);
  }
  /** Where one member has read up to. See {@link RoomDirectory.readCursorFor}. */
  readCursorFor(roomId: string, authorId: string): number | null {
    return this.parts.directory.readCursorFor(roomId, authorId);
  }
  /** A page of history, oldest-first. See {@link RoomReads.listEntries}. */
  listEntries(
    roomId: string,
    viewer: RoomViewer,
    opts: { before?: number; limit: number }
  ): RoomEntry[] {
    return this.parts.reads.listEntries(roomId, viewer, opts);
  }
  /** A page plus the thread roots it points outside itself. See {@link RoomReads.listEntryPage}. */
  listEntryPage(
    roomId: string,
    viewer: RoomViewer,
    opts: { before?: number; limit: number }
  ): RoomEntryListResponse {
    return this.parts.reads.listEntryPage(roomId, viewer, opts);
  }
  /**
   * Dispatch one already-imported remote entry through this service's sole dispatcher.
   *
   * Only the remote subscription bridge calls this after durable cache import and
   * its own freshness, enrollment and authorization checks. It intentionally has
   * no caller-controlled bypass flags or write behavior.
   */
  dispatchImportedRemoteEntry(roomId: string, entry: RoomEntry): void {
    const room = this.parts.core.store.getRoom(roomId);
    if (!room) return;
    this.triggers.dispatch(room, entry);
  }

  /**
   * Write a post. See {@link RoomPosting.post}.
   *
   * @param roomId - The room.
   * @param viewer - Who decides whether the room is visible (today `input.authorId`'s viewer).
   * @param input - The post itself.
   * @param unverifiedAgent - An agent named by a header nothing verifies (the HTTP
   *   routes): kept marked as an outsider's ({@link postAuthorBound}).
   * @param authorBound - What the post hands on to the turns it starts; see
   *   {@link PersonPostBound}.
   */
  post(
    roomId: string,
    viewer: RoomViewer,
    input: RoomPostInput,
    unverifiedAgent = false,
    authorBound?: PersonPostBound
  ): PostedEntry {
    const bound = postAuthorBound(unverifiedAgent, authorBound);
    return this.parts.posting.post(roomId, viewer, input, bound);
  }
  /** Post because the agent decided to. See {@link RoomPosting.postFromTool}. */
  postFromTool(...args: Parameters<RoomPosting['postFromTool']>): PostedEntry {
    return this.parts.posting.postFromTool(...args);
  }
  /** A page of one room's history for a member. See {@link RoomReads.readHistory}. */
  readHistory(
    roomId: string,
    viewer: RoomViewer,
    opts: { limit: number; before?: number; threadRootEntryId?: string }
  ): RoomEntry[] {
    return this.parts.reads.readHistory(roomId, viewer.authorId, opts);
  }
  /** Whether a room mirrors a Community's. See {@link RoomStore.isRemoteTimelineRoom}. */
  isMirroredRoom(roomId: string): boolean {
    return this.parts.core.store.isRemoteTimelineRoom(roomId);
  }
  /** Who is the team, for a team-only room not archived (see `roomTeamOf`); else `null`. */
  teamForReads(roomId: string): ((authorId: string) => boolean) | null {
    const archived = this.parts.core.store.getRoom(roomId)?.archived !== false;
    return archived ? null : roomTeamOf(this.parts.core, roomId);
  }
  /** One entry by id, for a member. See {@link RoomReads.readEntry}. */
  readEntry(roomId: string, viewer: RoomViewer, entryId: string): RoomEntry | null {
    return this.parts.reads.readEntry(roomId, viewer.authorId, entryId);
  }
  /** The messages in one room that match some words. See {@link RoomSearch.searchHistory}. */
  searchHistory(
    roomId: string,
    viewer: RoomViewer,
    opts: { query: string; limit: number; threadRootEntryId?: string }
  ): RoomEntry[] {
    return this.parts.search.searchHistory(roomId, viewer.authorId, opts);
  }
  /** How much of the room log one caller may search. See {@link RoomSearch.searchScope}. */
  searchScope(viewer: RoomViewer): RoomSearchScope {
    return this.parts.search.searchScope(viewer);
  }
  /** The rooms one member belongs to. See {@link RoomMemberDirectory.listMemberRooms}. */
  listMemberRooms(viewer: RoomViewer): MemberRoomSummary[] {
    return this.parts.memberDirectory.listMemberRooms(viewer);
  }
  /** One room in full, roster included. See {@link RoomMemberDirectory.describeRoom}. */
  describeRoom(roomId: string, viewer: RoomViewer): RoomDetail {
    return this.parts.memberDirectory.describeRoom(roomId, viewer.authorId);
  }
  /** The caller's member rooms that match a filter. See {@link RoomMemberDirectory.findMemberRooms}. */
  findMemberRooms(viewer: RoomViewer, filter: FindMemberRoomsFilter): RoomDetail[] {
    return this.parts.memberDirectory.findMemberRooms(viewer, filter);
  }
  /** Turn a `@handle` into an author. See {@link RoomMemberDirectory.findAuthorByHandle}. */
  findAuthorByHandle(token: string): AuthorRecord | null {
    return this.parts.memberDirectory.findAuthorByHandle(token);
  }
  /** Search across every room a member belongs to. See {@link RoomSearch.searchMemberRooms}. */
  searchMemberRooms(viewer: RoomViewer, opts: { query: string; limit: number }): MemberRoomMatch[] {
    return this.parts.search.searchMemberRooms(viewer, opts);
  }
  /** Refuse anyone not on a room's roster. See {@link RoomVisibility.requireMembership}. */
  requireMembership(roomId: string, viewer: RoomViewer): Room {
    return this.parts.visibility.requireMembership(roomId, viewer.authorId);
  }
  /** A room's whole history as JSONL. See {@link RoomReads.exportRoom}. */
  *exportRoom(roomId: string, viewer: RoomViewer): Generator<RoomExportLine> {
    yield* this.parts.reads.exportRoom(roomId, viewer);
  }
  /** Refuse a caller who is not a person. See {@link RoomVisibility.requirePersonAuthor}. */
  requirePersonAuthor(authorId: string, what: string): void {
    this.parts.visibility.requirePersonAuthor(authorId, what);
  }
  /** Refuse anyone who may not attach a file. See {@link RoomVisibility.assertCanAttach}. */
  assertCanAttach(roomId: string, viewer: RoomViewer): void {
    this.parts.visibility.assertCanAttach(roomId, viewer);
  }
  /** Refuse anyone who may not read a room's files. See {@link RoomVisibility.assertCanReadFiles}. */
  assertCanReadFiles(roomId: string, viewer: RoomViewer): void {
    this.parts.visibility.assertCanReadFiles(roomId, viewer.authorId);
  }
  /** Refuse anyone who may not save a room's files. See {@link RoomVisibility.assertCanWriteFiles}. */
  assertCanWriteFiles(roomId: string, viewer: RoomViewer): void {
    this.parts.visibility.assertCanWriteFiles(roomId, viewer.authorId);
  }
  /** Whether a caller may read one attachment. See {@link RoomVisibility.canReadAttachment}. */
  canReadAttachment(
    roomId: string,
    viewer: RoomViewer,
    attachment: { entryId: string | null; authorId: string }
  ): boolean {
    return this.parts.visibility.canReadAttachment(roomId, viewer, attachment);
  }
  /** Write a message from outside this machine. See {@link RoomEntryWriter.postExternal}. */
  postExternal(
    roomId: string,
    input: RoomExternalPostInput
  ): { entry: RoomEntry; author: AuthorRecord; joined: boolean } {
    return this.parts.writer.postExternal(roomId, input);
  }
  /** Mark a milestone in a room. See {@link RoomSystemPosts.postMoment}. */
  postMoment(
    roomId: string,
    input: { text: string; moment: RoomMoment; authorId?: string; subjectAuthorId?: string }
  ): RoomEntry {
    return this.parts.systemPosts.postMoment(roomId, input);
  }
  /** Post an agent's scripted greeting, waking nobody. See {@link RoomSystemPosts.postAgentGreeting}. */
  postAgentGreeting(
    roomId: string,
    input: { authorId: string; text: string; greeting: 'first-run' }
  ): RoomEntry {
    return this.parts.systemPosts.postAgentGreeting(roomId, input);
  }
  /** Post a to-do's card, waking nobody. See {@link RoomSystemPosts.postTodoCard}. */
  postTodoCard(roomId: string, input: { text: string; todoId: string }): RoomEntry {
    return this.parts.systemPosts.postTodoCard(roomId, input);
  }
  /** Whether one entry is in one room's log. */
  hasEntry(roomId: string, entryId: string): boolean {
    return this.parts.core.store.getEntryById(roomId, entryId) !== null;
  }
  /** The room holding a well-known key (`'team'`), archived or not, or `null`. */
  findWellKnownRoom(key: string): Room | null {
    return this.parts.core.store.findByWellKnown(key);
  }
  /** Announce merged work. See {@link RoomSystemPosts.postMergeEvent}. */
  postMergeEvent(
    roomId: string,
    input: { text: string; merge: RoomMergeEvent; subjectAuthorId: string }
  ): RoomEntry {
    return this.parts.systemPosts.postMergeEvent(roomId, input);
  }
  /** Announce a person's change to the room's files. See {@link RoomSystemPosts.postFileChangeEvent}. */
  postFileChangeEvent(
    roomId: string,
    input: { text: string; fileChange: RoomFileChangeEvent; subjectAuthorId: string }
  ): RoomEntry {
    return this.parts.systemPosts.postFileChangeEvent(roomId, input);
  }
  /** Write a service notice with its private source receipt in the same transaction; no agent dispatch. */
  postServiceNotification(
    roomId: string,
    entryId: string,
    text: string,
    within: (tx: DbTransaction) => void,
    bind: (tx: DbTransaction, seq: number) => void
  ): RoomEntry {
    return this.parts.systemPosts.postServiceNotification(roomId, entryId, text, within, bind);
  }

  /** Write the room's own voice. See {@link RoomSystemPosts.postNotice}. */
  postNotice(
    roomId: string,
    body: RoomEntryBody,
    cascade?: { root: string; depth: number },
    replyTo?: string,
    sourceKey?: string
  ): RoomEntry {
    return this.parts.systemPosts.postNotice(roomId, body, cascade, replyTo, sourceKey);
  }
  /** Turns taken per author in one cascade. See {@link RoomReads.turnsByAuthorInCascade}. */
  turnsByAuthorInCascade(roomId: string, cascadeRoot: string): Map<string, number> {
    return this.parts.reads.turnsByAuthorInCascade(roomId, cascadeRoot);
  }
  /** Put one emoji on one entry, or take it back. See {@link RoomReactions.toggleReaction}. */
  toggleReaction(
    roomId: string,
    entryId: string,
    viewer: RoomViewer,
    emoji: string,
    on?: boolean
  ): { reacted: boolean; frequents: string[] } {
    return this.parts.reactions.toggleReaction(roomId, entryId, viewer, emoji, on);
  }
  /** One entry's reactions right now. See {@link RoomReactions.reactionsFor}. */
  reactionsFor(roomId: string, entryId: string): RoomEntryReaction[] {
    return this.parts.reactions.reactionsFor(roomId, entryId);
  }
  /** A room's whole trailing reaction state. See {@link RoomReactions.reactionResync}. */
  reactionResync(roomId: string, historyLimit: number): RoomReactionEvent[] {
    return this.parts.reactions.reactionResync(roomId, historyLimit);
  }
  /**
   * Tell a mirrored room's open readers that some of its entries were rewritten
   * in place (DOR-2336). Call AFTER the rewrite commits: the frames carry the
   * rows as the log holds them then. A room that is not a remote mirror sends
   * nothing. See {@link RoomReads.revisedEntries}.
   *
   * @param roomId - The local room backing the mirror.
   * @param seqs - The local positions the change rewrote.
   */
  publishEntryRevisions(roomId: string, seqs: readonly number[]): void {
    this.parts.publisher.publishRevisions(this.parts.reads.revisedEntries(roomId, seqs));
  }
  /** A mirrored room's trailing window, for a resume. See {@link RoomReads.revisionResync}. */
  revisionResync(roomId: string, historyLimit: number): RoomRevisionEvent[] {
    return this.parts.reads.revisionResync(roomId, historyLimit);
  }
  /** The snapshot a cold SSE connect opens with. See {@link RoomReads.snapshot}. */
  snapshot(
    roomId: string,
    viewer: RoomViewer,
    historyLimit: number
  ): { room: RoomWithRoster; entries: RoomEntry[]; cursor: number; canvas: CanvasDocument[] } {
    return this.parts.reads.snapshot(roomId, viewer, historyLimit);
  }
  /**
   * Every live canvas document as its own frame — the resync a stream resume
   * sends. See {@link RoomCanvasService.resync}.
   *
   * @param roomId - The room.
   * @returns One `canvas` frame per live document.
   */
  canvasResync(roomId: string): RoomEvent[] {
    return this.parts.canvas.resync(roomId);
  }
  /** The highest `seq` this room has issued. See {@link RoomReads.maxSeq}. */
  maxSeq(roomId: string): number {
    return this.parts.reads.maxSeq(roomId);
  }
  /** Every entry after a cursor — the SSE replay read. See {@link RoomReads.entriesAfter}. */
  entriesAfter(roomId: string, afterSeq: number): RoomEntry[] {
    return this.parts.reads.entriesAfter(roomId, afterSeq);
  }
  /** Deliver an ephemeral signal. See {@link RoomPublisher.publishSignal}. */
  publishSignal(
    roomId: string,
    signal: SignalType,
    authorId: string,
    presence?: Partial<RoomPresencePayload>
  ): void {
    this.parts.publisher.publishSignal(roomId, signal, authorId, presence);
  }
  /** Register the bridge's presence forwarder. See {@link RoomPublisher.setSignalListener}. */
  setSignalListener(listener: RoomSignalListener | undefined): void {
    this.parts.publisher.setSignalListener(listener);
  }
  /** Register the bridge's inline-delivery hook. See {@link RoomPublisher.setEntryCommitListener}. */
  setEntryCommitListener(listener: ((entry: RoomEntry) => void) | undefined): void {
    this.parts.publisher.setEntryCommitListener(listener);
  }
}
