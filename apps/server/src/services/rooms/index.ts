import { isServerPrincipal } from '../connectors/principal/server-principal.js';
import type { ServerPrincipalProof } from '../core/connections-lease/index.js';
/**
 * Rooms subsystem barrel + factory (spec `rooms`, ADR 260726-170125).
 *
 * `createRoomSubsystem` wires the store, author registry, live broadcaster and
 * service from the DB handle; `set/getRoomService` provide the module singleton
 * the routes read, mirroring the `workspace` domain and the `runtimeRegistry`
 * access idiom.
 *
 * @module server/services/rooms
 */
import { agents, authors as authorRows, sessionMetadata, eq, type Db } from '@dorkos/db';
import { AgentBehaviorSchema } from '@dorkos/shared/mesh-schemas';
import {
  USER_CONFIG_DEFAULTS,
  sameSidebarItem,
  type UserConfig,
} from '@dorkos/shared/config-schema';
import { TEAM_ROOM_WELL_KNOWN } from '@dorkos/shared/room-schemas';
import { nameForAgents } from './room-context.js';
import { configManager } from '../core/config-manager.js';
import { readOperatorDisplayName } from '../core/config/operator-display-name.js';
import { readOperatorTimeZone } from '../core/config/operator-time-zone.js';
import { onProjectorTurnBoundary } from '../session/session-state-projector.js';
import { watchRoomAwaiting } from './awaiting/room-awaiting.js';
import type { ReadCursorService } from '../core/read-cursor-service.js';
import { roomReadCursors } from './service/room-audience.js';
import { readOwnerAccount } from '../core/auth/index.js';
import { indexRoomEntry, roomsSource, searchMessages } from '../search/index.js';
import { BridgeStore } from '../relay/chat-bridge/bridge-store.js';
import { AuthorRegistry, isOwnerRecord } from './author-registry.js';
import { ensureHandles } from './handles/ensure-handles.js';
import type { EngagedWindow } from './engagement.js';
import type { CollectWindow } from './room-collect.js';
import type { ResponseGateMode } from './response-gate/routing-rules.js';
import { ReactionStore } from './reactions/reaction-store.js';
import {
  CanvasDocumentStore,
  CanvasService,
  SESSION_AGENT_AUTHOR,
  parseScope,
  publishSessionCanvas,
  sessionCanvasViewers,
  setCanvasService,
} from '../canvas/index.js';
import { AttachmentRowStore } from './attachments/attachment-row-store.js';
import type { RoomRepoService } from './repo/room-repo-service.js';
import type { RoomFilesService } from './repo/room-files.js';
import type { RoomFileEditor } from './repo/room-file-editor.js';
import type { RoomWorktreeManager } from './repo/room-worktree-manager.js';
import type { RoomMergeService } from './repo/room-merge-service.js';
import type { RoomAgentLookup } from './room-errors.js';
import { resolveRoomLimits, type RoomLimitsResolver } from './limits/room-limits.js';
import { postAuthorViewer, RoomService } from './room-service.js';
import type { RoomMirrorAccess, RoomMirrorWritePolicy } from './service/room-service-deps.js';
import { RoomStore } from './room-store.js';
import { createRoomMessageLookup } from './session-bindings/room-message-lookup.js';
import { setRoomMessageLookup } from '../session/chat-messages/room-message-stamps.js';
import { setStoredEntryHoldReader } from '../core/turn-power/turn-levels.js';
import { storedEntryHoldReader } from './limits/stored-entry-hold.js';
import { RoomBroadcaster } from './room-stream.js';
import type { RoomTurnRunner } from './room-trigger.js';
import { RoomTurnBudget, type TurnBudgetLimits } from './limits/turn-budget.js';
import { rememberTurnBudget } from './limits/shared-turn-budget.js';
import { createSessionRoomTurnRunner } from './room-turn-runner.js';
import { storedUsageLimit } from './notices/usage-limit.js';
import { getRoomSeatMover } from './reseat/create-seat-mover.js';
import { roomOutsidersReader } from './reseat/room-outsiders.js';
import { clearStaleReceipts } from './receipts/turn-receipts.js';
import { lastPersonSignalAt, WelcomeBackGreeter } from './welcome-back/greeter.js';
import { createSessionWorkSource, type RecentChats } from './welcome-back/work-source.js';
import { setRoomSeatRoutes } from '../session/chat-messages/chat-message-current.js';

/** The wired rooms subsystem. */
export interface RoomSubsystem {
  service: RoomService;
  store: RoomStore;
  /** The attachment ROW store. The bytes live behind `RoomAttachmentStore`. */
  attachments: AttachmentRowStore;
  authors: AuthorRegistry;
  broadcaster: RoomBroadcaster;
  /** The bridge identity/ref store `createBridgedRoom` writes through. */
  bridges: BridgeStore;
  /**
   * The user-side read-state service these rooms read and write — whichever one
   * the caller passed, or the default built over the same database.
   *
   * Handed back so a caller wiring a server can register THE SAME instance as
   * the module singleton `PUT /api/read-cursors/:kind/:id` resolves. Two
   * instances over one database behave identically, but two over DIFFERENT ones
   * (which is what a test that builds a subsystem and forgets this gets) leave
   * the two routes writing to two tables.
   */
  readCursors: ReadCursorService;
  /**
   * What your agents may say when you come back after being away
   * (spec `team-room-home` D5.2).
   *
   * Handed back so the read-state route can tell it a person is here — the one
   * signal on this server that a REQUEST the person's own client made, rather
   * than a tab that happens to be open, says somebody is at the keyboard.
   */
  welcomeBack: WelcomeBackGreeter;
  /** The canvas service built and registered over this database. */
  canvas: CanvasService;
  /** Same physical document store used by canvas commands and lifecycle transactions. */
  canvasDocuments: CanvasDocumentStore;
}

/** Builds persisted remote-mirror policy only after room stores and authors exist. */
export interface RoomMirrorRuntime {
  mirrorAccess: RoomMirrorAccess;
  mirrorWrites: RoomMirrorWritePolicy;
}

/**
 * Read an agent's handle, display name and manifest `responseMode` out of the
 * mesh cache, keyed on its directory. The default {@link RoomAgentLookup}.
 *
 * Keyed on `agents.project_path` (`NOT NULL UNIQUE`) rather than the manifest
 * ULID (ADR 260726-170126). The row's `id` is carried on the ANSWER, which is a
 * different thing: it is what lets the handle and dispatch seams tell the
 * current occupant of a directory from a previous one whose author row is still
 * around (ADR 260801-003051).
 *
 * **A missing row is what makes an author a ghost**, and the absence of a status
 * filter here is deliberate: an `unreachable` agent — a laptop that closed its
 * lid — still has a row, still resolves, and keeps its name mid-conversation.
 *
 * Exported so the tests that pin ghost and stale-generation behaviour drive the
 * reader that ships, rather than a second one written beside it: M2 and M3 must
 * agree about which agent occupies a directory, and they only do because both
 * read this table.
 *
 * @param db - The consolidated DB handle.
 */
export function createAgentLookup(db: Db): RoomAgentLookup {
  return {
    byPath(agentPath) {
      const row = db.select().from(agents).where(eq(agents.projectPath, agentPath)).get();
      if (!row) return null;
      const behavior = AgentBehaviorSchema.safeParse(safeJson(row.behaviorJson));
      return {
        id: row.id,
        name: row.name,
        displayName: row.displayName ?? row.name,
        responseMode: behavior.success ? behavior.data.responseMode : 'always',
        emoji: row.icon,
        color: row.color,
      };
    },
  };
}

/**
 * The install-wide `rooms` settings, or `null` when they cannot be read.
 *
 * `null` rather than a throw, because `RoomService.post` resolves limits on
 * EVERY write: a config manager that is not up yet — or a config file that
 * cannot be read — must never be able to stop a room accepting messages.
 * {@link resolveRoomLimits} lands a `null` on the schema's own defaults, so the
 * failure mode is "the limits used their defaults", never "the limits were
 * absent", which is the only direction it is safe to fail in.
 */
function readRoomsConfig() {
  try {
    return configManager.get('rooms');
  } catch {
    return null;
  }
}

/**
 * The ladder, bound to this install's rooms table.
 *
 * One indexed primary-key read per resolution, and it is resolved per dispatch
 * rather than captured — so an override set on a room, or a number changed in
 * Settings, binds the very next message rather than the next server start. A
 * room that has vanished resolves to the install's own limits.
 *
 * @param store - The rooms table, for the first rung.
 */
function createRoomLimitsResolver(store: RoomStore): RoomLimitsResolver {
  return (roomId) => resolveRoomLimits(store.getRoom(roomId), readRoomsConfig());
}

/**
 * The two hourly ceilings, as the budget reads them — and the one place the
 * room/install asymmetry is spelled out in code.
 *
 * `perRoom` goes through the ladder, so a room may raise, lower or switch off
 * its own hourly ceiling. `global` does NOT and cannot: it reads the
 * install-wide toggle and the install-wide number, because
 * `rooms.maxAutomaticTurnsTotalPerHour` is the ceiling on what every room
 * together may cost and no room has a say in it. An unlimited ROOM is therefore
 * still charged against the install's hour — see `room-limits.ts`.
 *
 * `null` from either is "this cap is off", which the budget treats as a state
 * rather than a large number.
 *
 * @param limitsFor - The bound ladder.
 */
function createTurnBudgetLimits(limitsFor: RoomLimitsResolver): TurnBudgetLimits {
  return {
    perRoom: (roomId) => {
      const limits = limitsFor(roomId);
      return limits.turnLimitsEnabled ? limits.maxAutoTurnsPerHour : null;
    },
    global: () => {
      const config = readRoomsConfig();
      const enabled = config?.turnLimitsEnabled ?? USER_CONFIG_DEFAULTS.rooms.turnLimitsEnabled;
      if (!enabled) return null;
      return (
        config?.maxAutomaticTurnsTotalPerHour ??
        USER_CONFIG_DEFAULTS.rooms.maxAutomaticTurnsTotalPerHour
      );
    },
  };
}

/**
 * A room-turn bound in milliseconds, read live from config and degrading to the
 * shipped default the same way {@link readMaxAgentDepth} does — a config
 * manager that is not up yet must never stop a room answering.
 *
 * @param field - Which `rooms.*` minutes field to read.
 */
function readRoomMinutesMs(field: 'replyWaitMinutes' | 'lateReplyCeilingMinutes'): number {
  try {
    return configManager.get('rooms')[field] * 60_000;
  } catch {
    return USER_CONFIG_DEFAULTS.rooms[field] * 60_000;
  }
}

/**
 * This install's extension → viewer overrides, or `undefined` when it has none.
 *
 * Read through the same tolerant path the room limits use: a config store that
 * cannot be read must not stop somebody opening a file, so an unreadable config
 * means the built-in viewer table, which is what every install without an
 * override already gets.
 */
function readViewerOverrides(): Record<string, string> | undefined {
  try {
    return configManager.get('workbench')?.defaultViewers;
  } catch {
    return undefined;
  }
}

/**
 * The live engaged-window ceilings, degrading to the shipped defaults the same
 * way {@link readMaxAgentDepth} does.
 *
 * Failing to the defaults keeps the window BOUNDED, which is the only direction
 * it is safe to fail in: an unreadable config must never be able to leave an
 * agent engaged forever.
 */
function readEngagedWindow(): EngagedWindow {
  try {
    const rooms = configManager.get('rooms');
    return { minutes: rooms.engagedWindowMinutes, posts: rooms.engagedWindowPosts };
  } catch {
    return {
      minutes: USER_CONFIG_DEFAULTS.rooms.engagedWindowMinutes,
      posts: USER_CONFIG_DEFAULTS.rooms.engagedWindowPosts,
    };
  }
}

/**
 * The live collect ceilings, degrading to the shipped defaults the same way
 * {@link readEngagedWindow} does — and failing in the same direction, which for
 * this pair means failing to the values that gather MORE into one turn. An
 * unreadable config must never be able to buy a turn per message.
 */
function readCollectWindow(quietMs: number): CollectWindow {
  try {
    const rooms = configManager.get('rooms');
    return { debounceMs: rooms.collectDebounceMs, maxEntries: rooms.collectMaxEntries, quietMs };
  } catch {
    return {
      debounceMs: USER_CONFIG_DEFAULTS.rooms.collectDebounceMs,
      maxEntries: USER_CONFIG_DEFAULTS.rooms.collectMaxEntries,
      quietMs,
    };
  }
}

/**
 * Whether the response gate is on, degrading to the shipped default the same way
 * {@link readEngagedWindow} does.
 *
 * Failing to the DEFAULT rather than to `'off'` is deliberate, and it is the
 * same direction every other reader here fails in: the failure mode is "the
 * setting used its default", never "the setting was absent". An unreadable
 * config file must not quietly buy back a turn per overheard message — and it
 * cannot silence anything either, because the gate only ever excuses a message
 * that named somebody else.
 */
function readResponseGate(): ResponseGateMode {
  try {
    return configManager.get('rooms').responseGate;
  } catch {
    return USER_CONFIG_DEFAULTS.rooms.responseGate;
  }
}

/**
 * How many files one message may carry, read live from `uploads.maxFiles` and
 * degrading to the shipped default the same way {@link readMaxAgentDepth} does.
 *
 * Failing to the default keeps the limit BOUNDED, which is the only safe
 * direction: an unreadable config must never let one message name every file in
 * the room.
 */
function readMaxAttachmentsPerEntry(): number {
  try {
    return configManager.get('uploads').maxFiles;
  } catch {
    return USER_CONFIG_DEFAULTS.uploads.maxFiles;
  }
}

/**
 * How many conversations one agent may work in at once, read live from
 * `rooms.maxConcurrentTurnsPerAgent` (DOR-2104).
 *
 * Two different failures, and only one of them is handled here. A value in the
 * file that the schema refuses (`0`, `99`, `"x"`) never reaches this function:
 * the config manager repairs it to the shipped default, three, when it loads the
 * file. What this catch covers is a config that cannot be read at all, and that
 * answers ONE rather than three, because one is the direction that cannot hurt:
 * it may make an agent wait for its other turn to finish, but never lets more
 * turns loose in one folder than a person asked for (the contention ADR
 * `260726-170125` measured). The slots (`limits/room-slots.ts`) read anything
 * below one as one too, so no path ends with an unbounded ceiling.
 */
function readMaxConcurrentTurnsPerAgent(): number {
  try {
    return configManager.get('rooms').maxConcurrentTurnsPerAgent;
  } catch {
    return 1;
  }
}

/**
 * Whether the operator has muted one room, read live from `ui.sidebar.muted`
 * and degrading to "not muted" the same way {@link readMaxAgentDepth} degrades
 * to its own default (spec `notification-system` task T11).
 *
 * "Not muted" is the safe failure direction here, the mirror image of every
 * other reader in this file: those bound what an agent may DO, so an
 * unreadable config has to fail toward the tighter limit. This one only
 * decides whether a `dm.received` row reaches the operator, so failing toward
 * SILENCE would be the config manager quietly deciding a real message never
 * happened — the config-read equivalent of the one thing `NotificationService`
 * itself promises never to do.
 *
 * `sameSidebarItem` is the exact equality the sidebar mutes and unmutes a room
 * with (`packages/shared/src/config-schema.ts`) — reused rather than
 * reimplemented, so there is no second "is this the same room" rule to drift
 * from the one the mute switch itself uses.
 *
 * @param roomId - The room to check.
 */
function readRoomMuted(roomId: string): boolean {
  try {
    const muted = configManager.get('ui').sidebar.muted;
    return muted.some((ref) => sameSidebarItem(ref, { kind: 'room', roomId }));
  } catch {
    return false;
  }
}

/**
 * The live `welcomeBack` block, degrading to the shipped defaults the same way
 * {@link readMaxAgentDepth} does — and for one extra reason of its own.
 *
 * A config manager that is not up yet must never decide, by accident, that this
 * install has the feature ON or OFF. Falling back to the schema's own defaults
 * keeps the answer the one a person would get if they had never touched the
 * setting, which is the only honest reading of an unreadable config here.
 */
function readWelcomeBack(): UserConfig['welcomeBack'] {
  try {
    return configManager.get('welcomeBack') ?? USER_CONFIG_DEFAULTS.welcomeBack;
  } catch {
    return USER_CONFIG_DEFAULTS.welcomeBack;
  }
}

/** Parse a JSON column, degrading to an empty object rather than throwing. */
function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/** Stops the current `room_awaiting` watch; replaced when a subsystem is built. */
let stopAwaitingWatch: (() => void) | undefined;

/**
 * Wire the rooms subsystem from the DB handle.
 *
 * @param opts.db - The consolidated DB handle.
 * @param opts.agents - Agent lookup override; defaults to the mesh-cache reader.
 * @param opts.turns - Turn runner override; defaults to the real session path.
 * @param opts.budget - Turn budget override; defaults to the configured hourly cap.
 * @param opts.readCursors - The install's user-side read-state service. Pass the
 *   one the rest of the server holds — a second instance over the same database
 *   behaves identically, so the default exists for tests and for the embedded
 *   transport, not as a second source of truth.
 * @param opts.canvasNow - The clock the canvas judges an edit lock against, so a
 *   test can move past its 45-second TTL without waiting.
 * @param opts.mirrorAccess - Persisted remote-mirror authorization. This is
 *   consulted before local owner-wide room visibility.
 * @param opts.mirrorWrites - Trusted remote-mirror outbox policy. The writer
 *   derives it from persisted mirror and enrollment state; callers cannot
 *   suppress dispatch themselves.
 * @param opts.createMirrorRuntime - Production composition hook for a mirror
 *   runtime that needs this factory's one store and author registry.
 */
export function createRoomSubsystem(opts: {
  db: Db;
  agents?: RoomAgentLookup;
  turns?: RoomTurnRunner;
  budget?: RoomTurnBudget;
  readCursors?: ReadCursorService;
  canvasNow?: () => number;
  /**
   * The channel quiet window (DOR-3398): `ROOM_BURST_QUIET_MS` from the
   * server's own startup. Absent, `0`: a test or harness keeps the fixed window
   * and does not wait 20s for every channel answer.
   */
  burstQuietMs?: number;
  /**
   * Whether agents introduce themselves to an ordinary channel they join
   * (DOR-2106). The server's own startup turns it on; absent, off, so a suite
   * counting turns or entries is not handed an introduction it did not ask for.
   */
  introduceAgents?: boolean;
  runtimePrincipalCurrent?: (proof: ServerPrincipalProof) => boolean;
  mirrorAccess?: RoomMirrorAccess;
  mirrorWrites?: RoomMirrorWritePolicy;
  /**
   * The newest chats in some agents' folders, read through the runtimes' own
   * list reads (welcome back). The server's startup hands it in; absent, none.
   */
  recentChats?: RecentChats;
  createMirrorRuntime?: (deps: {
    store: RoomStore;
    authors: AuthorRegistry;
    attachments: AttachmentRowStore;
  }) => RoomMirrorRuntime;
}): RoomSubsystem {
  const store = new RoomStore(opts.db);
  const limitsFor = createRoomLimitsResolver(store);
  const reactions = new ReactionStore(opts.db);
  // Receipts a restart left behind (DOR-2823).
  clearStaleReceipts(reactions);
  const canvasDocuments = new CanvasDocumentStore(opts.db);
  const attachments = new AttachmentRowStore(opts.db);
  const agentLookup = opts.agents ?? createAgentLookup(opts.db);
  const authors = new AuthorRegistry(opts.db, agentLookup);
  const bridges = new BridgeStore(opts.db);
  // A room post that reaches a room-attached chat shows its real author there (DOR-2113).
  setRoomMessageLookup(createRoomMessageLookup(store, authors, bridges));
  // A Wi-Fi post's hold, read from its row after a restart (DOR-3037).
  setStoredEntryHoldReader(storedEntryHoldReader(opts.db));
  const mirrorRuntime = opts.createMirrorRuntime?.({ store, authors, attachments });
  const broadcaster = new RoomBroadcaster();
  // **One canvas service per process, built here and registered here.** It is
  // the single writer for every scope (spec `canvas-agent-seat` §1.2), and this
  // is the only place that holds both halves of what it needs: the rows, and the
  // room broadcaster a room frame goes out on. Session frames ride the projector
  // instead, which is what `publishSessionCanvas` reaches — so the routing
  // decision lives in one function rather than inside the service.
  const canvas = new CanvasService({
    documents: canvasDocuments,
    resolveOpener: (scope, authorId, tx, principal) => {
      const parsed = parseScope(canvasDocuments.lifecycle.resolveScope(scope));
      let agentPath: string | undefined;
      let runtime: string | null | undefined;
      let authorStamp: string | null | undefined;
      if (parsed.kind === 'session') {
        if (
          authorId !== SESSION_AGENT_AUTHOR ||
          !isServerPrincipal(principal) ||
          principal.claims.kind !== 'runtime' ||
          opts.runtimePrincipalCurrent?.(principal) !== true
        )
          return null;
        const claims = principal.claims;
        if (
          canvasDocuments.lifecycle.resolveScope(`session:${claims.canonicalSessionId}`) !== scope
        )
          return null;
        const session = tx
          .select()
          .from(sessionMetadata)
          .where(eq(sessionMetadata.sessionId, parsed.id))
          .get();
        agentPath = session?.agentPath ?? undefined;
        runtime = session?.runtime;
        if (claims.agentPath !== agentPath || claims.runtime !== runtime) return null;
        authorStamp = claims.agentId;
      } else if (parsed.kind === 'room') {
        const author = tx.select().from(authorRows).where(eq(authorRows.id, authorId)).get();
        if (author?.kind !== 'agent' || author.retiredAt) return null;
        agentPath = author.naturalKey;
        authorStamp = author.mintedForManifestId;
      }
      if (!agentPath) return null;
      const agent = tx.select().from(agents).where(eq(agents.projectPath, agentPath)).get();
      if (
        !agent ||
        agent.status !== 'active' ||
        (authorStamp !== undefined && authorStamp !== agent.id) ||
        (runtime !== undefined && agent.runtime !== runtime)
      )
        return null;
      return agent.id;
    },
    channels: {
      publish: (scope, frame) => {
        const parsed = parseScope(scope);
        if (parsed.kind === 'room') broadcaster.publish(parsed.id, frame);
        else if (parsed.kind === 'session') publishSessionCanvas(parsed.id, frame);
      },
      viewers: (scope) => {
        const parsed = parseScope(scope);
        if (parsed.kind === 'room') return broadcaster.subscriberCount(parsed.id);
        if (parsed.kind === 'session') return sessionCanvasViewers(parsed.id);
        return 0;
      },
    },
    // Named as an agent reads them: this text reaches agents (DOR-2458).
    displayNameFor: (authorId) =>
      nameForAgents(
        {
          authors,
          isOwnerAuthor: (id) => authors.isOwner(id, readOwnerAccount()?.id ?? null),
          operatorName: readOperatorDisplayName,
        },
        authorId,
        { sentenceStart: true }
      ) ?? 'Somebody',
    // Read per call, never captured: a person who tells DorkOS in Settings to
    // open CSVs in the plain editor must get that answer from the agent's next
    // open too, and both sides resolve through `canvasContentForFile`.
    viewerOverrides: () => readViewerOverrides(),
    ...(opts.canvasNow ? { now: opts.canvasNow } : {}),
  });
  setCanvasService(canvas);
  // Asks for `service` only when a cursor moves, long after it exists.
  const readCursors = opts.readCursors ?? roomReadCursors(opts.db, () => service);
  const service: RoomService = new RoomService({
    store,
    ...((mirrorRuntime?.mirrorAccess ?? opts.mirrorAccess)
      ? { mirrorAccess: mirrorRuntime?.mirrorAccess ?? opts.mirrorAccess }
      : {}),
    ...((mirrorRuntime?.mirrorWrites ?? opts.mirrorWrites)
      ? { mirrorWrites: mirrorRuntime?.mirrorWrites ?? opts.mirrorWrites }
      : {}),
    reactions,
    canvasDocuments,
    canvas,
    attachments,
    authors,
    broadcaster,
    // A failed turn whose account ran out of usage says when it can answer
    // again (DOR-2823). Read at the moment of failure, never cached.
    usageLimitFor: storedUsageLimit,
    // Re-seating: a seat whose account runs out moves to another account and
    // keeps answering. The mover is built by the rooms startup step, after
    // this graph, so it is read per turn.
    seatMover: getRoomSeatMover,
    // Whether a room's lines may name the owner's accounts (Security Must 7):
    // anything outside or marked in its posts, and any member who is not the
    // owner's own (an outside author, or a person who is not the owner) even
    // before they have said a word.
    roomHasOutsiders: roomOutsidersReader(opts.db, store, authors),
    bridges,
    agents: agentLookup,
    turns:
      opts.turns ??
      createSessionRoomTurnRunner({
        waitMs: () => readRoomMinutesMs('replyWaitMinutes'),
        ceilingMs: () => readRoomMinutesMs('lateReplyCeilingMinutes'),
      }),
    // Read per turn, never captured: the manager is registered later in
    // bootstrap (it needs this very service's claim map), and an install with no
    // repo machinery answers `null` forever, which puts every turn in the
    // agent's own directory exactly as before.
    worktrees: () => tryGetRoomWorktreeManager(),
    // The budget reads its own spent hour back out of this database at
    // construction, so the ceilings mean an hour of wall clock rather than an
    // hour of uptime (DOR-1205).
    budget: rememberTurnBudget(
      opts.budget ?? new RoomTurnBudget({ limits: createTurnBudgetLimits(limitsFor), db: opts.db })
    ),
    // The message index, behind its port. Composed here rather than imported by
    // the service so the rooms domain neither knows the index is FTS5 nor which
    // `sourceId` its own rows carry.
    findMessages: ({ rooms: scoped, query, limit }) =>
      searchMessages(opts.db, {
        scopes: [
          {
            sourceId: roomsSource.id,
            visibility: 'containers',
            containers: scoped.map((room) => ({
              originKey: room.roomId,
              afterOrdinal: room.afterSeq,
            })),
          },
        ],
        query,
        limit,
      }).map((hit) => ({ roomId: hit.originKey, seq: hit.ordinal })),
    // The write half of that port: an entry is indexed the moment it is
    // committed, so a person can find what they just said instead of waiting up
    // to five minutes for the reconciler (spec Amendment 6). It never throws —
    // a failure logs and leaves the sweep to catch this room up.
    indexEntry: ({ roomId, seq }) => indexRoomEntry(opts.db, roomId, seq),
    // Resolved per write, not captured once: changing a ceiling in Settings —
    // or on the room — has to bound the very next cascade, not the next server
    // start. Turning limits back ON is the direction that must never wait for a
    // restart.
    limitsFor,
    // Read per dispatch, for the same reason: shortening the window in Settings
    // has to bind the very next message, not the next server start.
    engagedWindow: readEngagedWindow,
    // Read per burst, for the same reason: lengthening the gathering window in
    // Settings has to bind the very next message.
    collect: () => readCollectWindow(opts.burstQuietMs ?? 0),
    // Read per sweep, for the same reason: switching the gate off in Settings
    // has to bind the very next burst.
    responseGate: readResponseGate,
    // Read per tick, for the same reason: shortening how long a room waits on a
    // busy agent has to bind the wait that is already running.
    holdCeilingMs: () => readRoomMinutesMs('lateReplyCeilingMinutes'),
    // Read at every claim decision, for the same reason: raising it in Settings
    // has to let the very next message start, and lowering it has to hold the
    // very next one — neither may wait for a restart.
    maxConcurrentTurnsPerAgent: readMaxConcurrentTurnsPerAgent,
    // Read per post, for the same reason: lowering the limit in Settings has to
    // bind the very next message.
    maxAttachmentsPerEntry: readMaxAttachmentsPerEntry,
    // Resolved per read rather than captured: the repo service is registered
    // later in bootstrap, and an install with no repo machinery answers `null`
    // forever — which is exactly right, because then no room has a shared tree
    // and every file document belongs to whoever opened it.
    roomRepoPath: (roomId) => {
      const repos = tryGetRoomRepoService();
      if (!repos) return null;
      return repos.repoPathFor(roomId);
    },
    // Read per check for the same reason, and for one more: an install becomes
    // owned partway through its life (the enable-login flow), so a value
    // captured at boot would leave the rooms domain believing forever that the
    // unbound `'local'` author is still the operator.
    isOwnerAuthor: (authorId) => authors.isOwner(authorId, readOwnerAccount()?.id ?? null),
    // Read per turn: the person can rename themselves at any time, and the
    // next turn's context has to call them by the new name (DOR-2458).
    operatorName: readOperatorDisplayName,
    // Read per turn for the same reason: the app seeds the zone from the
    // browser, and a person who moves has their next turn read in the new one
    // (FB-66). Unset or unreadable falls back to this server's own zone.
    operatorTimeZone: readOperatorTimeZone,
    // The record-based twin, for a caller that already fetched a batch of
    // rows and would otherwise pay `isOwnerAuthor`'s re-query per member.
    isOwnerRecord: (record) => isOwnerRecord(record, readOwnerAccount()?.id ?? null),
    // A THIRD question, not a third spelling of the two above: whose WORDS these
    // are, which the platform-identity link widens and the two authority
    // predicates deliberately do not (DOR-1778, `isOwnerVoiceRecord`). Read per
    // check for the same reason they are — an install becomes owned partway
    // through its life, and a link made in the app has to silence the very next
    // message.
    isOwnerVoice: (authorId) => authors.isOwnerVoice(authorId, readOwnerAccount()?.id ?? null),
    readCursors,
    // Read per post, for the same reason as every reader above: muting a room
    // in the sidebar has to silence the very next `dm.received`, not the next
    // server start.
    isRoomMuted: readRoomMuted,
    ...(opts.introduceAgents ? { introduceAgents: () => true } : {}),
  });
  // The last subsystem built owns the live awaiting-count watch (DOR-3236).
  stopAwaitingWatch?.();
  stopAwaitingWatch = watchRoomAwaiting(store.sessionLedger, service);
  // **Here, not at a boot-time hook, and the difference is the ordering bug the
  // reservation exists to prevent.** `dorkos` has to be held before ANY author
  // can be minted — an agent whose manifest name is `DorkOS` that joins a room
  // first would otherwise take it and leave the room's own voice as `dorkos-2`.
  // Wiring it into the subsystem's own construction makes that structural: the
  // registry cannot exist without the reservations existing, on every install
  // path that can take them. The backfill rides along because it wants the same
  // guarantee — the reservations are taken before it derives.
  //
  // A READ-ONLY subsystem is the one exception, and it does not weaken the
  // invariant: it cannot mint a handle either, so there is no race for it to
  // lose, and the reservations it would take are already in the database that
  // whichever DorkOS wrote it took them in.
  ensureHandles(opts.db, authors);
  const welcomeBack = new WelcomeBackGreeter({
    settings: readWelcomeBack,
    // Resolved per return rather than captured: #team is seeded during boot and
    // an install can be greeted before this factory has ever seen it.
    teamRoomId: () => store.findByWellKnown(TEAM_ROOM_WELL_KNOWN)?.id ?? null,
    work: createSessionWorkSource({
      store,
      authors,
      // Handed in at startup: a chat list read, not turn code. None, no news.
      recentChats: opts.recentChats ?? (() => Promise.resolve([])),
    }),
    // The ordinary guarded path, deliberately — a welcome-back line is a post
    // like any other, so membership, the cascade stamp and the turn budget
    // bind it without this module restating any of them. The entry id comes
    // back because an offer turn is framed around the line it follows.
    // Written as the agent it greets for, which is also the viewer that decides the room is visible.
    post: (roomId, input) => service.post(roomId, postAuthorViewer(authors, input), input).id,
    // The one thing here that can spend a model turn, and only when
    // `welcomeBack.offersEnabled` says it may. It goes through the room's own
    // turn machinery, so the session binding, both busy ceilings and the
    // automatic-turn budget bind an offer exactly as they bind a reply.
    offers: { ask: (input) => service.askAside(input) },
    lastSeenAt: (userId) => lastPersonSignalAt(opts.db, userId),
  });
  return {
    service,
    store,
    attachments,
    authors,
    broadcaster,
    bridges,
    readCursors,
    welcomeBack,
    canvas,
    canvasDocuments,
  };
}

let active: RoomService | null = null;

// **The turn boundary is the only seam a targeted canvas write can close on**
// (spec `canvas-agent-seat` §9). A ONE-ON-ONE session has no turn id — that
// lives under `session.roomTurn`, threaded from the room runner — so the id a
// targeted write is charged and ledgered against is derived, and this is what
// ends it: one coalesced line per room it wrote to, and fresh allowances for the
// next turn.
//
// Wired at module scope, beside the canvas domain's own two listeners and for
// the reason its doc gives: both shells import this module and only one of them
// runs `index.ts`. It is a no-op until a room service is registered, a no-op on
// `interaction_resolved` (a person answering mid-turn is not a turn that ended),
// and a no-op for a session that targeted nothing — which is nearly all of them.
//
// A ROOM turn is untouched: its own `turnId` is still finished by the runner's
// collector, and `finishTargetedTurns` only ever closes ids in the `session:`
// namespace.
onProjectorTurnBoundary((sessionId, kind) => {
  if (kind !== 'turn_end') return;
  active?.canvas.finishTargetedTurns(sessionId);
});

/**
 * Register the active RoomService at bootstrap.
 *
 * @param service - The wired service.
 */
export function setRoomService(service: RoomService): void {
  active = service;
  // A spin-off started from a room's seat reports back into it (DOR-3488).
  setRoomSeatRoutes(service);
}

/** Read the active RoomService (throws if bootstrap has not run). */
export function getRoomService(): RoomService {
  if (!active) throw new Error('RoomService not initialized');
  return active;
}

let activeWelcomeBack: WelcomeBackGreeter | null = null;

/**
 * Register the active welcome-back greeter at bootstrap, beside
 * {@link setRoomService}.
 *
 * @param greeter - The wired greeter.
 */
export function setWelcomeBackGreeter(greeter: WelcomeBackGreeter): void {
  activeWelcomeBack = greeter;
}

/**
 * The active welcome-back greeter, or `null` when this process has none.
 *
 * **`null` rather than a throw**, unlike every other getter here, because its
 * one caller is a person's read-state write: a surface that runs without the
 * rooms graph (the embedded transport, a test that wired only what it needed)
 * must still be able to record what somebody has read. A greeting is the
 * feature that goes missing, and nothing else.
 */
export function getWelcomeBackGreeter(): WelcomeBackGreeter | null {
  return activeWelcomeBack;
}

// The two attachment seams live in their own module so the domain's own callers
// can reach them without importing this barrel; re-exported here so every
// existing caller is unchanged.
export {
  getAttachmentRowStore,
  getRoomAttachmentStore,
  setRoomAttachmentStores,
} from './attachments/attachment-stores.js';

let activeRepos: RoomRepoService | null = null;

/**
 * Register the room-repo service at bootstrap, beside
 * {@link setRoomAttachmentStores} and for the same reason: WHERE a room's files
 * live is a deployment decision made once in `index.ts`, and this module must
 * not make it.
 *
 * @param service - The wired service.
 */
export function setRoomRepoService(service: RoomRepoService): void {
  activeRepos = service;
}

/** The active room-repo service (throws if bootstrap has not run). */
export function getRoomRepoService(): RoomRepoService {
  if (!activeRepos) throw new Error('RoomRepoService not initialized');
  return activeRepos;
}

/**
 * The active room-repo service, or `null` when bootstrap has not registered
 * one.
 *
 * For callers on a TURN's path rather than a request's. A route that reaches
 * for a room's files was asked for them and should say so if the service is
 * missing; a room turn was asked to answer a message, and refusing it because
 * an optional subsystem is absent would take a room down over a feature it does
 * not use. The embedded read-only subsystem is the ordinary case: it never
 * bootstraps one, and every room there is simply a room without files.
 */
export function tryGetRoomRepoService(): RoomRepoService | null {
  return activeRepos;
}

let activeRoomFiles: RoomFilesService | null = null;

/**
 * Register the read-only room files service at bootstrap, beside
 * {@link setRoomRepoService} and for the same reason.
 *
 * Its own singleton rather than a method on the repo service: enabling a repo
 * is a write a member makes once, reading its files is a request path every
 * member takes, and the two share nothing but the store.
 *
 * @param service - The wired service.
 */
export function setRoomFilesService(service: RoomFilesService): void {
  activeRoomFiles = service;
}

/** The active room files service (throws if bootstrap has not run). */
export function getRoomFilesService(): RoomFilesService {
  if (!activeRoomFiles) throw new Error('RoomFilesService not initialized');
  return activeRoomFiles;
}

let activeRoomFileEditor: RoomFileEditor | null = null;

/**
 * Register the room file editor at bootstrap, beside
 * {@link setRoomFilesService}.
 *
 * Its own singleton rather than a method on the read service, for the reason
 * that one gives about the repo service: reading a room's files is something
 * every member does on a request path, and saving one is a write into the
 * integration tree that has to hold the room's queue. They share a store and a
 * provenance walk, and nothing else.
 *
 * @param editor - The wired editor.
 */
export function setRoomFileEditor(editor: RoomFileEditor): void {
  activeRoomFileEditor = editor;
}

/** The active room file editor (throws if bootstrap has not run). */
export function getRoomFileEditor(): RoomFileEditor {
  if (!activeRoomFileEditor) throw new Error('RoomFileEditor not initialized');
  return activeRoomFileEditor;
}

let activeWorktrees: RoomWorktreeManager | null = null;

/**
 * Register the room-worktree manager at bootstrap, beside
 * {@link setRoomRepoService}.
 *
 * @param manager - The wired manager.
 */
export function setRoomWorktreeManager(manager: RoomWorktreeManager): void {
  activeWorktrees = manager;
}

/**
 * The active room-worktree manager, or `null` where none was wired.
 *
 * **Nullable, unlike every getter above it, and that is the point.** Its one
 * consumer is the cwd rung on the hot path of every room turn — the dispatcher's
 * `resolveCwd`, which feeds the session-cwd resolver — and it must place a turn
 * on an install whose repo machinery was never
 * bootstrapped. Throwing here would turn "this deployment has no room repos"
 * into "this room stopped answering".
 */
export function tryGetRoomWorktreeManager(): RoomWorktreeManager | null {
  return activeWorktrees;
}

let activeMerges: RoomMergeService | null = null;

/**
 * Register the room merge service at bootstrap, beside
 * {@link setRoomRepoService}.
 *
 * Its own singleton rather than a field on the repo service, because the two
 * answer different questions with different dependencies — one owns the binding
 * on disk, the other owns the integration tree and the room's log — and folding
 * them together would give the enable path a reason to know about the room
 * service.
 *
 * @param service - The wired service.
 */
export function setRoomMergeService(service: RoomMergeService): void {
  activeMerges = service;
}

/** The active room merge service (throws if bootstrap has not run). */
export function getRoomMergeService(): RoomMergeService {
  if (!activeMerges) throw new Error('RoomMergeService not initialized');
  return activeMerges;
}

let activeBridges: BridgeStore | null = null;
let activeAuthors: AuthorRegistry | null = null;

/**
 * Register the active bridge store and author registry at bootstrap, beside
 * {@link setRoomService}. These are the two seams a bridged room needs that the
 * `RoomService` does not expose publicly (the `room_bridges` visibility write
 * and the operator's own author id), and the test-control seed route reaches
 * them through the getters below — the same singleton pattern the runtime
 * registry already uses. Nothing on the production request path reads them.
 *
 * @param bridges - The wired bridge store.
 * @param authors - The wired author registry.
 */
export function setRoomInternals(bridges: BridgeStore, authors: AuthorRegistry): void {
  activeBridges = bridges;
  activeAuthors = authors;
}

/** Read the active bridge store (throws if bootstrap has not run). */
export function getBridgeStore(): BridgeStore {
  if (!activeBridges) throw new Error('BridgeStore not initialized');
  return activeBridges;
}

/** Read the active author registry (throws if bootstrap has not run). */
export function getRoomAuthors(): AuthorRegistry {
  if (!activeAuthors) throw new Error('AuthorRegistry not initialized');
  return activeAuthors;
}

// The barrel carries only what leaves this domain: the service the routes call,
// the typed refusals they map onto status codes, and the author shape the
// caller-resolution helper returns. Everything else — the store, the roster,
// the broadcaster, and the pure addressing/cascade/mention rules — is imported
// from its own module by the code that uses it, so this file does not accrue a
// re-export for every symbol the domain happens to have.
export { RoomService, type PostedEntry } from './room-service.js';
export {
  RoomError,
  RoomRepoConfigUnsafeError,
  roomRefusalFor,
  type RoomErrorCode,
  type RoomAgentLookup,
} from './room-errors.js';
export { isOwnerRecord, toAuthorRef, type AuthorRecord } from './author-registry.js';
export { resolveOperatorAuthor } from './operator-author.js';
export { agentCaller, authorOf, callerViewer } from './service/room-caller-author.js';
export { roomAuthorFactsById, roomWorkSpace } from './service/room-author-facts.js';
export { shareRoomCanvasMedia } from './canvas/room-canvas-media.js';
export type { RoomTurnRunner } from './room-trigger.js';
export { RoomTurnBudget } from './limits/turn-budget.js';
