/**
 * The wiring: every collaborator a room service is made of, built once in
 * dependency order.
 *
 * It lives beside `room-service.ts` rather than inside it so the front door
 * stays a list of verbs. Nothing here decides anything — read it to find out
 * WHICH module answers a question, and read that module to find out how.
 *
 * **The three write-back hooks stay the service's, not this module's.** They
 * are handed in rather than pointed at the collaborators directly, because the
 * dispatcher's reply has always been written by `RoomService.post` and its
 * refusals by `RoomService.postNotice` — the front door, not the module behind
 * it. Routing them anywhere else would change what a caller that wraps those
 * methods observes, which is the one thing a split of this class may not do.
 *
 * @module server/services/rooms/service/room-collaborators
 */
import { nameForAgents } from '../room-context.js';
import { RoomAuthority } from './room-authority.js';
import { RoomBridgeCreation } from '../manage/room-bridge-create.js';
import { RoomBridgeLifecycle } from '../manage/room-bridge-lifecycle.js';
import { createRoomCore, type RoomCore, type RoomWriteBack } from './room-core.js';
import { RoomDirectory } from '../manage/room-directory.js';
import { RoomEntryWriter } from '../messages/room-entry-writer.js';
import { RoomLifecycle } from '../manage/room-lifecycle.js';
import { RoomMemberDirectory } from '../manage/room-member-directory.js';
import { RoomMembership } from '../manage/room-membership.js';
import { RoomDepartures } from '../manage/room-departures.js';
import { RoomMessageNotifier } from '../messages/room-message-notifier.js';
import { RoomPosting } from '../messages/room-posting.js';
import { RoomProjection } from './room-projection.js';
import { RoomPublisher } from './room-publisher.js';
import { RoomReactions } from '../messages/room-reactions.js';
import { RoomReads } from '../messages/room-reads.js';
import { RoomSearch } from '../messages/room-search.js';
import type { RoomServiceDeps } from './room-service-deps.js';
import { RoomSystemPosts } from '../messages/room-system-posts.js';
import { RoomTurnControl } from '../manage/room-turn-control.js';
import { RoomUpdates } from '../manage/room-updates.js';
import { RoomCanvasService } from '../canvas/room-canvas-service.js';
import { RoomFollowService } from '../follow/room-follow-service.js';
import { RoomHandoffs } from '../handoff/room-handoff.js';
import { RoomVisibility } from './room-visibility.js';
import { RoomIntroductions } from '../introductions/introducer.js';

/** Every part of one room service, and the state they all share. */
export interface RoomCollaborators {
  /** The shared state — the stores, the ports and the live config reads. */
  readonly core: RoomCore;
  /** May you see this room, may you read its log, may you touch its files. */
  readonly visibility: RoomVisibility;
  /** May you change it. */
  readonly authority: RoomAuthority;
  /** Rows in, what a reader is handed out. */
  readonly projection: RoomProjection;
  /** The two streams a room fans out on, and the bridge's two listeners. */
  readonly publisher: RoomPublisher;
  /** Patching a room that already exists. */
  readonly updates: RoomUpdates;
  /** Opening one. */
  readonly lifecycle: RoomLifecycle;
  /** Whether a committed entry earns the operator a notification. */
  readonly notifier: RoomMessageNotifier;
  /** The shared write half of every post that reaches a room's log. */
  readonly writer: RoomEntryWriter;
  /** The two doors a message comes through, and the files it may bring. */
  readonly posting: RoomPosting;
  /** The room speaking in its own voice — a milestone, a merge, a notice. */
  readonly systemPosts: RoomSystemPosts;
  /** The room half of bridging a platform chat for the first time. */
  readonly bridgeCreation: RoomBridgeCreation;
  /** Disconnecting, re-bridging, and the bridge's own small writes. */
  readonly bridgeLifecycle: RoomBridgeLifecycle;
  /** Who is in a room. */
  readonly membership: RoomMembership;
  /** Agents leaving your team, and coming back (DOR-2095). */
  readonly departures: RoomDepartures;
  /** The lists the app draws, and where each reader has got to in them. */
  readonly directory: RoomDirectory;
  /** The rooms an agent can find its own way around. */
  readonly memberDirectory: RoomMemberDirectory;
  /** Every way a room's own log is read back. */
  readonly reads: RoomReads;
  /** Every search this domain answers, and the scope each runs under. */
  readonly search: RoomSearch;
  /** Putting an emoji on a message, and taking it back. */
  readonly reactions: RoomReactions;
  /** What a room is working on, and the three ways a person steers it. */
  readonly turnControl: RoomTurnControl;
  /** The room's shared canvas — the table, and the one writer that changes it. */
  readonly canvas: RoomCanvasService;
  /** Who is following whose browser here, and the two frames that carry it. */
  readonly follow: RoomFollowService;
  /** One seat per agent per room, and the hand-off between them (DOR-3397). */
  readonly handoffs: RoomHandoffs;
  /** Agents introducing themselves to channels they join (DOR-2106). */
  readonly introductions: RoomIntroductions;
}

/**
 * Build one room service's parts, in the order their dependencies allow.
 *
 * @param deps - Everything the service was constructed from.
 * @param writeBack - How the trigger dispatcher reaches back into the service.
 * @returns Every collaborator, sharing one {@link RoomCore}.
 */
export function createRoomCollaborators(
  deps: RoomServiceDeps,
  writeBack: RoomWriteBack
): RoomCollaborators {
  // Audiences run only after construction, against the live visibility gate below.
  const core = createRoomCore(deps, writeBack, (roomId, authorId) =>
    visibility.requireMembership(roomId, authorId)
  );
  const visibility = new RoomVisibility(core);
  const authority = new RoomAuthority(core);
  const projection = new RoomProjection(core);
  const publisher = new RoomPublisher(core);
  const notifier = new RoomMessageNotifier(core);
  const writer = new RoomEntryWriter(core, publisher, notifier);
  const posting = new RoomPosting(core, visibility, writer);
  const systemPosts = new RoomSystemPosts(core, visibility, publisher, posting);
  // After `systemPosts`: an agent archiving a channel posts the room's notice
  // before the archive lands (spec `agent-permissions` D12).
  const updates = new RoomUpdates(core, visibility, authority, projection, systemPosts);
  const turnControl = new RoomTurnControl(core, visibility);
  // Before the two doors into a room, which both hand their joiners to it.
  const introductions = new RoomIntroductions({
    enabled: () => deps.introduceAgents?.() ?? false,
    room: (roomId) => core.store.getRoom(roomId),
    isBridged: (roomId) => deps.bridges.findBridgeByRoom(roomId) !== null,
    isMirrored: (roomId) => core.store.isRemoteTimelineRoom(roomId),
    author: (authorId) => core.authors.getById(authorId) ?? undefined,
    hasMoment: (roomId, key) => core.store.hasMoment(roomId, key),
    postMoment: (roomId, input) => systemPosts.postMoment(roomId, input),
    ask: (input) => turnControl.askAside(input),
  });
  const lifecycle = new RoomLifecycle(
    core,
    visibility,
    authority,
    projection,
    updates,
    introductions
  );
  const bridgeCreation = new RoomBridgeCreation(core, projection);
  const bridgeLifecycle = new RoomBridgeLifecycle(
    core,
    visibility,
    authority,
    projection,
    updates,
    systemPosts
  );
  const membership = new RoomMembership(core, visibility, authority, systemPosts, introductions);
  // The canvas is handed `systemPosts.postCanvasEvent` rather than reaching for
  // the store, so the single write path into a room's log stays the front door's
  // — the same shape the merge service is given. Built BEFORE `reads` because a
  // room's cold-connect snapshot carries the whole table.
  const canvas = new RoomCanvasService({
    canvas: core.canvas,
    visibility,
    broadcaster: core.broadcaster,
    postCanvasEvent: (roomId, input, bind) => systemPosts.postCanvasEvent(roomId, input, bind),
    // Canvas sentences are stored and read back by the next turn, so they name
    // the operator the way an agent must read them (DOR-2458).
    displayNameFor: (authorId) =>
      nameForAgents(core, authorId, { sentenceStart: true }) ?? 'Somebody',
    roomRepoPath: core.roomRepoPath,
    ...(core.canvasNow ? { now: core.canvasNow } : {}),
  });
  // Follow claims are memory-only and never persisted, so this is built last and
  // reaches for nothing the rest of the wiring does not already hold.
  const follow = new RoomFollowService({
    visibility,
    publisher,
    authors: core.authors,
    ...(core.canvasNow ? { now: core.canvasNow } : {}),
  });
  return {
    core,
    visibility,
    authority,
    projection,
    publisher,
    updates,
    lifecycle,
    notifier,
    writer,
    posting,
    systemPosts,
    bridgeCreation,
    bridgeLifecycle,
    membership,
    departures: new RoomDepartures(core, membership),
    follow,
    directory: new RoomDirectory(core, visibility, projection),
    memberDirectory: new RoomMemberDirectory(core, visibility),
    reads: new RoomReads(core, visibility, projection, canvas),
    search: new RoomSearch(core, visibility, projection),
    reactions: new RoomReactions(core, visibility, publisher),
    turnControl,
    canvas,
    handoffs: new RoomHandoffs(
      core,
      (roomId, entryId, body, within, bind) =>
        systemPosts.postServiceNotification(roomId, entryId, body, within, bind),
      // A hand-off its busy room chat did not take in time is posted for it (DOR-4252).
      { post: (roomId, viewer, input, bind) => posting.postStandIn(roomId, viewer, input, bind) }
    ),
    introductions,
  };
}
