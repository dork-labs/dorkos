/**
 * A wired rooms subsystem for tests, with the turn machinery replaced.
 *
 * Everything except the runner is the real thing — the real store, the real
 * author registry, the real service, and above all the real trigger dispatcher.
 * That is the point: the cascade tests must exercise the code that ships, not a
 * loop written beside it. Only {@link ScriptedTurnRunner} stands in, because the
 * alternative is a model call.
 *
 * **The run record is real too** (T10b). The harness's database carries the run
 * record, its outbox and a started worker (`room-test-record.ts`), and its runs go
 * to a computer face that stands in for the launch path. So a trigger's waiting
 * run is saved, admitted and let go exactly as on a Mac; the scripted runner
 * plays the turn and ends the run. The runners live in `room-test-runners.ts`
 * and `room-test-gated-runner.ts`, re-exported here.
 *
 * @module server/services/rooms/__tests__/room-test-harness
 */
import type { RoomSeatMover } from '../reseat/seat-mover.js';
import { createTestDb } from '@dorkos/test-utils/db';
import type { CreateRoomRequest } from '@dorkos/shared/room-schemas';
import type { Db } from '@dorkos/db';
import { BridgeStore } from '../../relay/chat-bridge/bridge-store.js';
import type { ReadCursorService } from '../../core/read-cursor-service.js';
import { roomReadCursors } from '../service/room-audience.js';
import { indexRoomEntry, roomsSource, searchMessages, SearchIndexer } from '../../search/index.js';
import { AuthorRegistry, isOwnerRecord } from '../author-registry.js';
import { USER_CONFIG_DEFAULTS } from '@dorkos/shared/config-schema';
import type { EngagedWindow } from '../engagement.js';
import type { ResponseGateMode } from '../response-gate/routing-rules.js';
import type { CollectWindow } from '../room-collect.js';
import { ReactionStore } from '../reactions/reaction-store.js';
import {
  CanvasDocumentStore,
  CanvasService,
  parseScope,
  publishSessionCanvas,
  sessionCanvasViewers,
  setCanvasService,
} from '../../canvas/index.js';
import { AttachmentRowStore } from '../attachments/attachment-row-store.js';
import type { RoomAgent, RoomAgentLookup } from '../room-errors.js';
import {
  RoomService,
  type RoomEntryIndexer,
  type RoomMessageFinder,
  type RoomMirrorAccess,
  type RoomMirrorWritePolicy,
} from '../room-service.js';
import { RoomStore } from '../room-store.js';
import type { RoomWorktreeManager } from '../repo/room-worktree-manager.js';
import { RoomBroadcaster } from '../room-stream.js';
import { resolveRoomLimits, type RoomLimitsResolver } from '../limits/room-limits.js';
import { RoomTurnBudget } from '../limits/turn-budget.js';
import { overThePort, scriptedRunner, type ScriptedTurnRunner } from './room-test-runners.js';
import { setRoomSlotSeat, type RoomSlotSeat, type RunRecord } from '../../runs/index.js';
import { createHarnessRecord, type HarnessComputer } from './room-test-record.js';
import '../../../__tests__/wire-member-directory.js';
import { wireHarnessMemberDirectory } from './harness-member-directory.js';
import type { RoomViewer } from '../../core/member-checks/member-gate.js';
import { viewerOf } from './room-viewers.js';
import { RoomTurnAnswers } from '../turn-answers/turn-answers.js';
import { registerEarlyFileChecks } from '../../../startup/runtimes/early-file-checks.js';

// As boot does, in a test's fresh module graph too: a post is refused until the checks are in.
registerEarlyFileChecks();

export * from './room-test-runners.js';
export * from './room-viewers.js';
export * from './room-test-gated-runner.js';

/** How many macrotask hops a room gets to reach a state before a test gives up. */
const SETTLE_HOPS = 500;

/**
 * Wait until the room has reached the state this step is about.
 *
 * `RoomService.triggersIdle()` is the right wait when every turn will settle,
 * and the wrong one whenever a turn is being held: it never resolves until the
 * test lands that turn. So those scenarios need a different wait, and the
 * obvious one — hop the macrotask queue a fixed number of times — is how a suite
 * acquires a test that usually passes. Two hops were enough on an idle machine
 * and not enough inside a full run, where several hundred test files share one
 * event loop; the scenarios then measured a room that had not finished moving.
 *
 * Waiting on the CONDITION removes the guess in both directions: it returns as
 * soon as the room is ready, and it fails with the state it wanted rather than
 * with a confusing assertion three lines later.
 *
 * Absence is never the condition. "Ana was not triggered again" is proved by
 * waiting for the thing that happens INSTEAD — the refusal notice, or the reply
 * that carried it — which is on the log by the time the dispatch that decided it
 * returns.
 *
 * @param reached - The state being waited for.
 * @param described - What that state is, for the failure message.
 */
export async function settleUntil(reached: () => boolean, described: string): Promise<void> {
  for (let hop = 0; hop < SETTLE_HOPS; hop += 1) {
    if (reached()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`the room never reached: ${described}`);
}

/**
 * An agent lookup over a fixed table, filled in with render defaults.
 *
 * `id` defaults to the directory itself. It stands for the occupant's manifest
 * ULID, and the only thing anything does with it is compare it against an author
 * row's generation stamp — so what matters in a fake is that it is stable per
 * directory and distinct between directories, which the key already is. A test
 * about a directory CHANGING HANDS overrides it, and pairs that with a real
 * `agents` row so the registry derives the same value.
 */
export function agentLookupFor(
  table: Record<string, Partial<RoomAgent> & { name: string }>
): RoomAgentLookup {
  return {
    byPath: (agentPath) => {
      const agent = table[agentPath];
      if (!agent) return null;
      return {
        id: agentPath,
        displayName: agent.name,
        responseMode: 'always',
        emoji: null,
        color: null,
        ...agent,
      };
    },
  };
}

/**
 * A create-room request that seeds no author ids, only agent directories: the
 * shape nearly every room test opens with.
 *
 * @param kind - A channel or a direct message.
 * @param title - The room's title.
 * @param agentPaths - Agent directories to seat with the creator.
 */
export function roomSpec(
  kind: CreateRoomRequest['kind'],
  title: string,
  agentPaths: string[] = []
): CreateRoomRequest {
  return { kind, title, members: [], agentPaths };
}

/** A wired subsystem plus the handles a test needs to drive it. */
export interface RoomHarness {
  db: Db;
  service: RoomService;
  store: RoomStore;
  reactions: ReactionStore;
  /** The attachment ROW store — what an attachment test seeds through. */
  attachments: AttachmentRowStore;
  authors: AuthorRegistry;
  /** The bridge identity/ref store — what a bridged-room test reads back against. */
  bridges: BridgeStore;
  /**
   * Where the PEOPLE in these rooms have read up to — the user-side cursor a
   * test reads back against, as distinct from `room_members.last_read_seq`,
   * which is what the ambient loop has shown an agent.
   */
  readCursors: ReadCursorService;
  /** The canvas rows, for a test that seeds or reads them directly. */
  canvasDocuments: CanvasDocumentStore;
  /** The live stream, so a test can subscribe and read the frames a room fans out. */
  broadcaster: RoomBroadcaster;
  runner: ScriptedTurnRunner;
  /** The real run record the room's turns are saved in, on this harness's database. */
  record: RunRecord;
  /**
   * The computer face that takes the record's runs and ends them as the runner
   * says; absent when the harness was handed a real record.
   */
  computer: HarnessComputer | undefined;
  /** The owner's human author id — the `'local'` sentinel, or the bound account. */
  human: string;
  /** The owner's room viewer (spec `member-checks` §8.4), made for {@link human} when read. */
  readonly viewer: RoomViewer;
  /**
   * Give this install an owner account, the way enabling login does.
   *
   * The live wiring reads ownership per check rather than capturing it, so this
   * is what lets a test drive the transition an install actually makes: rooms
   * and messages first, an account afterwards.
   *
   * @param userId - The owner's account id.
   * @returns The owner's author id, which does not change.
   */
  setOwner(userId: string): string;
  /**
   * Sweep the message index once.
   *
   * Rarely needed now: this harness wires the real write-through, so anything
   * posted THROUGH the service is already indexed when `post` returns, exactly
   * as it is in production (message-search spec Amendment 6). What still needs a
   * sweep is anything written around the service — rows inserted straight into
   * `room_entries` by a fixture, or a room whose entries predate the index — and
   * that is what this is for.
   */
  indexMessages(): Promise<void>;
}

/**
 * Wire a rooms subsystem over a fresh in-memory database.
 *
 * @param opts.agents - The agent table this install knows about. Pass a FUNCTION
 *   to build the lookup from the harness's own database — that is how a test
 *   about ghosts or a directory changing hands drives the reader that ships
 *   (`createAgentLookup`), so the handle seam and the author registry agree
 *   about which agent occupies a directory instead of agreeing by fixture.
 * @param opts.runner - The scripted runner; defaults to one that says "on it".
 * @param opts.maxAgentDepth - The cascade ceiling. Pinned to a literal on
 *   purpose — a test that read the same config the code reads could only prove
 *   the two agree, never that they agree on the right number.
 *
 *   **Every limit option here is the CONFIG rung of the ladder** (DOR-1429).
 *   The harness resolves limits through the real `resolveRoomLimits` over the
 *   real rooms table, so a test that writes an override onto a room — through
 *   `service.updateRoom` or `store.updateRoom` — beats whatever it passed here,
 *   exactly as a person setting one would.
 * @param opts.maxTurnsPerAgentPerCascade - How many automatic turns ONE agent
 *   may run inside one cascade. Defaults to **1**, which is the shape every
 *   scenario in this suite was written against and is still a real setting a
 *   person can choose: at 1 the repeat rule fires on an agent's second turn, so
 *   a two-agent ping-pong stops at the first repeat and a refusal is one message
 *   away in any test that wants one. A test ABOUT the counter pins its own N.
 * @param opts.turnLimitsEnabled - Whether automatic-reply limits apply at all,
 *   INSTALL-WIDE. Defaults to `true`, the shipped posture. A test that passes
 *   `false` is testing the unlimited path, where neither the guard nor either
 *   hourly cap is asked. A room that turns its OWN limits off is a different
 *   test: it still spends against the install's hourly total.
 *   Pass a FUNCTION to move it mid-test, the way the live config reader does —
 *   that is how a test proves an unlimited stretch left the hourly window
 *   unspent, by turning limits back on and finding the allowance intact.
 * @param opts.maxAutomaticTurnsPerRoomPerHour - The per-room spend cap. Also a
 *   literal, and high enough by default that it never silently masks a cascade
 *   test — a budget refusal and a guard refusal look alike from the outside.
 * @param opts.maxAutomaticTurnsTotalPerHour - The install-wide spend cap.
 * @param opts.budgetNow - The budget's own clock, so a test can roll the hourly
 *   window without sleeping for an hour. Only the BUDGET reads it; everything
 *   else in the room still runs on the wall clock, which is what a test about
 *   spending across a window boundary wants.
 * @param opts.engagedWindow - The two engaged-window ceilings. A literal for the
 *   same reason as the ceiling above, and shipped-default-shaped so a test that
 *   does not care about the window still gets the behaviour a person would.
 * @param opts.collect - The collect window (RP8). Defaults to a debounce of
 *   **zero**, which is the same gathering path the product runs and not a way
 *   round it: a collection still opens, still closes on its own macrotask, and
 *   still becomes exactly one turn. What zero removes is the WAIT, so a suite
 *   that is not about the window does not spend half a second per message
 *   proving a timer works. A test that IS about the window pins a real one.
 * @param opts.holdCeilingMs - How long a message waits on an agent busy in
 *   ANOTHER room before this room gives up on it and writes the one
 *   `held-too-long` line. Defaults to the shipped hour, so a test that is not
 *   about the bound never trips it; a test that IS about it pins a short one.
 * @param opts.maxAttachmentsPerEntry - How many files one message may carry.
 * @param opts.ownerUserId - The account that owns this install, when the test is
 *   about one. Omitted means "no accounts", which is the default posture and the
 *   one where the `'local'` author is the owner. Resolved through the real
 *   {@link AuthorRegistry.isOwner} rather than a stub, so a test proves the
 *   predicate that ships.
 */
export function createRoomHarness(opts: {
  agents: RoomAgentLookup | ((db: Db) => RoomAgentLookup);
  runner?: ScriptedTurnRunner;
  maxAgentDepth?: number;
  maxTurnsPerAgentPerCascade?: number;
  turnLimitsEnabled?: boolean | (() => boolean);
  maxAutomaticTurnsPerRoomPerHour?: number;
  maxAutomaticTurnsTotalPerHour?: number;
  engagedWindow?: EngagedWindow;
  /** The usage limit a chat's account hit, for the out-of-usage notice (DOR-2823). */
  usageLimitFor?: (sessionId: string) => { resetsAt: string | null } | null;
  /** The room seat mover (re-seat). Absent: seats never move. */
  seatMover?: () => RoomSeatMover | null;
  /** Whether a room has outsiders, so a move's line names no account. */
  roomHasOutsiders?: (roomId: string) => boolean;
  /**
   * `rooms.responseGate`. Defaults to the SHIPPED value, so a test that says
   * nothing measures what an install does — a harness pinned to `'off'` would
   * make every room test a test of a configuration nobody runs.
   */
  responseGate?: ResponseGateMode;
  collect?: CollectWindow;
  holdCeilingMs?: number;
  /**
   * `rooms.maxConcurrentTurnsPerAgent` — how many turns one agent may run in
   * its directory at once. A FUNCTION as well as a number, so a test can move it
   * while turns are live, the way Settings does.
   *
   * **Defaults to 1, not the shipped 3, and deliberately.** Most suites that
   * reach the second ceiling are about what a HOLD does — its indicator, its
   * expiry, its promotion — and one busy room is the smallest setup that makes
   * one. A test about the dial itself pins its own number.
   */
  maxConcurrentTurnsPerAgent?: number | (() => number);
  maxAttachmentsPerEntry?: number;
  /**
   * The clock the canvas judges an edit lock against.
   *
   * Defaults to the real one. A test about the lock's lazy TTL passes its own,
   * so the 45-second rule is measured rather than waited out.
   */
  canvasNow?: () => number;
  /**
   * The room's own shared checkout, for the canvas reader rule (§8.1).
   *
   * Defaults to "this install has no repo machinery", which is the state every
   * other test in this suite runs in.
   */
  roomRepoPath?: (roomId: string) => string | null;
  ownerUserId?: string;
  /** Whether agents introduce themselves on joining a channel (DOR-2106). Off by default. */
  introduceAgents?: boolean;
  /** The operator's profile name, as `config.profile.displayName` supplies it. */
  operatorName?: () => string | null;
  /** The owner's IANA zone, as `config.profile.timezone` supplies it (FB-66). */
  operatorTimeZone?: () => string;
  budgetNow?: () => number;
  /**
   * Which rooms the operator has muted, as a live predicate (spec
   * `notification-system` task T11) — defaults to "nothing is muted", the same
   * default the live config reader degrades to. A test about mute passes its
   * own, over a `Set` it can mutate mid-test the way a real toggle would.
   */
  isRoomMuted?: (roomId: string) => boolean;
  /** Which agents the owner made, by id (spec `fewer-asks` §7.3); absent, none. */
  isOwnerMadeAgent?: (agentId: string) => boolean;
  /**
   * The message-index write-through, for the one test that needs it to FAIL.
   *
   * Defaults to the real one over this harness's own database. A test proving
   * that a broken index cannot break a room post passes a function that throws
   * — which is the only way to drive that guard, since the shipped
   * implementation is the thing that promises never to throw.
   */
  indexEntry?: RoomEntryIndexer;
  /**
   * The message-index READER, for the tests that need to know whether it was
   * asked at all.
   *
   * Defaults to the real one over this harness's own database — which is what
   * every scope test wants, since a fake finder would make the scope rules a
   * test of the fake. A test that asserts a query was SHORT-CIRCUITED passes a
   * spy instead: "returns nothing" and "never asked" are different claims, and
   * an empty result cannot tell them apart.
   */
  findMessages?: RoomMessageFinder;
  /**
   * The install's room-worktree manager, for the project-room tests.
   *
   * Absent — the default — is an install with no repo machinery, where every
   * turn runs in the agent's own directory exactly as it did before the cwd rung
   * existed. That default is what keeps every other test in this suite a test of
   * the behavior it was written for.
   */
  worktrees?: () => RoomWorktreeManager | null;
  /** Persisted remote-cache authorization, for RoomService integration tests. */
  mirrorAccess?: RoomMirrorAccess;
  /** Trusted remote-mirror delivery policy, for real writer transaction tests. */
  mirrorWrites?: RoomMirrorWritePolicy;
  /**
   * A migrated database to run on, for the tests that read its file. Defaults to a fresh
   * in-memory one.
   */
  db?: Db;
  /**
   * A run record to save the room's runs in, with its own computer face (the
   * real door, `room-real-door.fixture.ts`). Absent, the harness makes its own.
   */
  record?: RunRecord;
  /** The clock of the harness's own record (leases, deadlines), for a restart test. */
  runNow?: () => number;
  /** The test runtime carries on a turn a restart cut (`continuesInterruptedTurn`, T10b-2). */
  continuesCut?: boolean;
  /** A pause admission reads, for the harness's own record. */
  pausedAgent?: (agentId: string | null, cwd: string | undefined) => { name: string } | undefined;
}): RoomHarness {
  const db = opts.db ?? createTestDb();
  const agentLookup = typeof opts.agents === 'function' ? opts.agents(db) : opts.agents;
  const authors = new AuthorRegistry(db, agentLookup);
  const runner = opts.runner ?? scriptedRunner();
  const maxAgentDepth = opts.maxAgentDepth ?? 3;
  const maxTurnsPerAgentPerCascade = opts.maxTurnsPerAgentPerCascade ?? 1;
  const limitsOption = opts.turnLimitsEnabled ?? true;
  const turnLimitsEnabled: () => boolean =
    typeof limitsOption === 'function' ? limitsOption : () => limitsOption;
  const perRoom = opts.maxAutomaticTurnsPerRoomPerHour ?? 1_000;
  const global = opts.maxAutomaticTurnsTotalPerHour ?? 100_000;
  const engagedWindow = opts.engagedWindow ?? { minutes: 10, posts: 5 };
  const responseGate = opts.responseGate ?? USER_CONFIG_DEFAULTS.rooms.responseGate;
  const collect = opts.collect ?? { debounceMs: 0, maxEntries: 20 };
  const holdCeilingMs = opts.holdCeilingMs ?? 60 * 60_000;
  const maxAttachmentsPerEntry = opts.maxAttachmentsPerEntry ?? 10;
  const isRoomMuted = opts.isRoomMuted ?? (() => false);
  // Mutable so `setOwner` can drive the transition, and read per check the way
  // the live wiring reads it — an install becomes owned partway through its life.
  let ownerUserId = opts.ownerUserId ?? null;
  // The member checks read the same owner the rooms do (G8b).
  wireHarnessMemberDirectory(() => ownerUserId);
  const store = new RoomStore(db);
  const reactions = new ReactionStore(db);
  const canvasDocuments = new CanvasDocumentStore(db);
  const attachments = new AttachmentRowStore(db);
  const bridges = new BridgeStore(db);
  // Addressed exactly as `createRoomSubsystem` addresses it: through this harness's real rooms.
  const readCursors = roomReadCursors(db, () => service);
  // The REAL ladder over the REAL rooms table, with this harness's options
  // standing in for the config rung — composed exactly as `createRoomSubsystem`
  // composes it. A stub resolver here would make every per-room-override test a
  // test of the stub, and the whole point of an override is that the store rung
  // beats the config rung.
  const limitsFor: RoomLimitsResolver = (roomId) =>
    resolveRoomLimits(store.getRoom(roomId), {
      turnLimitsEnabled: turnLimitsEnabled(),
      maxAgentDepth,
      maxTurnsPerAgentPerCascade,
      maxAutomaticTurnsPerRoomPerHour: perRoom,
    });
  const broadcaster = new RoomBroadcaster();
  // The REAL writer, composed the way `createRoomSubsystem` composes it, so the
  // room suites exercise the shared service rather than a stand-in.
  const canvas = new CanvasService({
    documents: canvasDocuments,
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
    displayNameFor: (authorId) => authors.getById(authorId)?.displayName ?? 'Somebody',
    ...(opts.canvasNow ? { now: opts.canvasNow } : {}),
  });
  setCanvasService(canvas);
  const service: RoomService = new RoomService({
    store,
    ...(opts.mirrorAccess ? { mirrorAccess: opts.mirrorAccess } : {}),
    ...(opts.mirrorWrites ? { mirrorWrites: opts.mirrorWrites } : {}),
    reactions,
    canvasDocuments,
    canvas,
    attachments,
    authors,
    broadcaster,
    bridges,
    agents: agentLookup,
    // A runner of the harness's own plays over its computer face; one given a
    // real record is the production runner, which hands its turns over itself.
    turns: opts.record
      ? runner
      : overThePort(runner, { end: (runId, ending) => computer?.end(runId, ending) }),
    ...(opts.worktrees ? { worktrees: opts.worktrees } : {}),
    budget: new RoomTurnBudget({
      db,
      // Wired like production: the per-room ceiling comes through the ladder so
      // a room's own override binds it, and the global one never does — a room
      // opts out of its own bounds, not out of the install's wallet.
      limits: {
        perRoom: (roomId) => {
          const limits = limitsFor(roomId);
          return limits.turnLimitsEnabled ? limits.maxAutoTurnsPerHour : null;
        },
        global: () => (turnLimitsEnabled() ? global : null),
      },
      ...(opts.budgetNow && { now: opts.budgetNow }),
    }),
    // The REAL index reader over the REAL index, composed exactly as
    // `createRoomSubsystem` composes it. A fake finder here would make every
    // `search_room_history` test a test of the fake — including the scope rules,
    // which are the half worth proving. `indexMessages()` below is what puts rows
    // in front of it.
    findMessages:
      opts.findMessages ??
      (({ rooms: scoped, query, limit }) =>
        searchMessages(db, {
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
        }).map((hit) => ({ roomId: hit.originKey, seq: hit.ordinal }))),
    // The REAL write-through too, for the same reason: it is what puts a posted
    // entry in front of the finder above without anybody sweeping, and a no-op
    // here would make every `search_history` test silently depend on the
    // explicit `indexMessages()` that production does not have.
    indexEntry: opts.indexEntry ?? (({ roomId, seq }) => indexRoomEntry(db, roomId, seq)),
    limitsFor,
    engagedWindow: () => engagedWindow,
    ...(opts.usageLimitFor ? { usageLimitFor: opts.usageLimitFor } : {}),
    ...(opts.seatMover ? { seatMover: opts.seatMover } : {}),
    ...(opts.roomHasOutsiders ? { roomHasOutsiders: opts.roomHasOutsiders } : {}),
    responseGate: () => responseGate,
    collect: () => collect,
    holdCeilingMs: () => holdCeilingMs,
    maxConcurrentTurnsPerAgent: () => {
      const option = opts.maxConcurrentTurnsPerAgent;
      if (typeof option === 'function') return option();
      return option ?? 1;
    },
    maxAttachmentsPerEntry: () => maxAttachmentsPerEntry,
    // No repo machinery by default, which is an install where no room has a
    // shared tree — so every file document on a canvas belongs to whoever opened
    // it, and §8.1's reader rule is exercised in its narrow form.
    roomRepoPath: opts.roomRepoPath ?? (() => null),
    ...(opts.canvasNow ? { canvasNow: opts.canvasNow } : {}),
    isOwnerAuthor: (authorId) => authors.isOwner(authorId, ownerUserId),
    ...(opts.operatorName ? { operatorName: opts.operatorName } : {}),
    ...(opts.operatorTimeZone ? { operatorTimeZone: opts.operatorTimeZone } : {}),
    isOwnerRecord: (record) => isOwnerRecord(record, ownerUserId),
    isOwnerVoice: (authorId) => authors.isOwnerVoice(authorId, ownerUserId),
    readCursors,
    isRoomMuted,
    ...(opts.introduceAgents ? { introduceAgents: () => true } : {}),
    ...(opts.isOwnerMadeAgent ? { isOwnerMadeAgent: opts.isOwnerMadeAgent } : {}),
  });
  // **The runner's voice, bound now that there is something to speak through.**
  // A scripted turn says what it says by calling the real posting capability,
  // exactly as an agent does, so it needs the service — which is built here,
  // after the runner (`turns: runner` above is why the order cannot flip).
  runner.speaksThrough(service);
  const seat: { slots?: RoomSlotSeat } = {};
  const own = opts.record
    ? undefined
    : createHarnessRecord(db, {
        roomSlots: () => seat.slots,
        ...(opts.runNow ? { now: opts.runNow } : {}),
        ...(opts.pausedAgent ? { pausedAgent: opts.pausedAgent } : {}),
        ...(opts.continuesCut
          ? {
              recovery: {
                capabilitiesOf: () => ({
                  continuesInterruptedTurn: true,
                  wakesForLostBackgroundWork: false,
                }),
                chainAnswered: (chainId: string) => new RoomTurnAnswers(db).answered(chainId),
              },
            }
          : {}),
      });
  const record = opts.record ?? own!.record;
  const computer = own?.computer;
  const { slots } = service.connectTurnLine(record.line);
  seat.slots = slots;
  // A record installed for the whole process reads the seat startup registers.
  if (opts.record) setRoomSlotSeat(slots);
  // As startup does: the slots from the record, then the worker's first pass.
  if (own) {
    record.rebuildRoomSlots();
    record.worker.start();
  }
  const human = ownerUserId === null ? authors.localHuman() : authors.bindOwner(ownerUserId);
  return {
    db,
    service,
    store,
    reactions,
    canvasDocuments,
    broadcaster,
    attachments,
    authors,
    bridges,
    readCursors,
    runner,
    record,
    computer,
    human: human.id,
    get viewer() {
      return viewerOf(service, human.id);
    },
    setOwner(userId) {
      ownerUserId = userId;
      return authors.bindOwner(userId).id;
    },
    async indexMessages() {
      await new SearchIndexer(db, [roomsSource]).sweep();
    },
  };
}
