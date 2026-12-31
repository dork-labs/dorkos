/**
 * Heartbeats at server startup and shutdown (spec `heartbeats` §3, §9, §11):
 * one call from the composition root builds the store, the outbox, the runner
 * and the event-wake hub, wires them to the services they read, hands over
 * what `GET /api/agents/:agentId/heartbeat` reads, and follows `heartbeats.enabled`.
 *
 * - **Off is really off** (§3.6). With `heartbeats.enabled` false nothing is
 *   armed and nothing is answered: no beat timer, no outbox tick, no event-wake
 *   window, and every source's wake (to-dos included) reaches no hub.
 *   Held raises stay rows and go out once heartbeats are on again.
 * - **To-do wakes** subscribe here through the same `wakeAgent` every
 *   other source uses, so the wakes the to-do service queued at its own
 *   start reach the hub only while heartbeats are on.
 *
 * @module services/heartbeats/heartbeats-wiring
 */
import { setBeatChatLookup, setBeatSessionSource } from '../tasks/agent-mode/agent-mode-beats.js';
import { randomUUID } from 'node:crypto';
import { agentPause } from '../mesh/pause/index.js';
import { and, desc, eq, gt } from 'drizzle-orm';
import type { MeshCore } from '@dorkos/mesh';
import { agentConnectionAttachments, pulseRuns, pulseSchedules, type Db } from '@dorkos/db';
import { resolveWorkingHours, zonedDay } from '@dorkos/shared/working-hours';
import { attemptKey, wordsReachedAgent } from '@dorkos/shared/run-schemas';
import { configManager } from '../core/config-manager.js';
import { runsSchedules } from '../core/agent-computer/sealed.js';
import { runtimeRegistry } from '../core/runtime-registry.js';
import type { TodoPromiseService } from '../todos/index.js';
import { resolveSessionCwd } from '../workspace/resolve-session-cwd.js';
import { auditTrail } from '../record/audit/audit-trail.js';
import { liveWakersOffReader } from './wakers-off/live-wakers-off.js';
import { setWakersOffReader } from './wakers-off/wakers-off-capability.js';
import type { SessionOriginResolvers } from '../session/origin/session-origin-overlays.js';
import type { SpaceTurnPort } from '../runs/index.js';
import type { FileVersionPort } from './marked-file/file-version.js';
import { setHeartbeatMarkClearer } from './marked-file/file-mark-capability.js';
import { createReportsToChain, OWNER_FALLBACK_ACCOUNT_ID } from './reports-to.js';
import { HeartbeatStore } from './heartbeat-store.js';
import type { CheckFreshBeatChat } from './beat-birth.js';
import type { BeatChatPlaces } from './moved-chat/moved-beat-chat.js';
import { RaiseStore } from './raises/raise-store.js';
import { queueManagerChange } from './raises/report-beat.js';
import { BeatOutbox } from './outbox.js';
import { BeatRunner, type BeatAgent } from './beat-runner.js';
import { createBeatTurnLauncher, ownTurnRunning } from './beat-launch.js';
import { createOpenWorkReader } from './gatherers/open-work-reader.js';
import { lanesPending } from './gatherers/open-work.js';
import { createIdleAlert } from './idle-watch/start-idle-alert.js';
import type { OpenWorkReader } from './gatherers/open-work.js';
import { createBeatAccounts } from './accounts/beat-accounts.js';
import { noteTurnStarted } from './beat-turns.js';
import { EventWakes, wakeAgent } from './event-wakes.js';
import { systemClock } from './beat-scheduler.js';
import { heartbeatStatus } from './heartbeat-status.js';
import { setMarkedRaisePort, setRaiseRecipientCheck } from './heartbeat-capabilities.js';
import type { MarkedRaisePort } from './raises/marked-room-raises.js';
import { measureAgent } from './measures/measures.js';
import { setHeartbeatPageReader } from './measures/page-capability.js';
import { setHeartbeatStatusReader, type ReadChatsRecorder } from './measures/status-capability.js';
import { mountTriage, type TriageMount } from './triage/triage-mount.js';
import {
  beatChatResolver,
  createDeliveries,
  createRecipientCheck,
  type DeliveryDeps,
} from './heartbeat-adapters.js';
import {
  createAddressedGatherer,
  createTodosGatherer,
  createHealthGatherer,
  createSchedulesGatherer,
  createWorkspaceGatherer,
  createWatchItemsGatherer,
  type GathererRegistry,
  type WatchItemsPort,
  type OwnRun,
} from './gatherers/index.js';

/** What the composition root hands over. */
export interface HeartbeatsWiringDeps extends DeliveryDeps {
  /** Enabled only when the local first binding can re-read the beat. */
  checkFreshChat?: CheckFreshBeatChat;
  /** The session list's origin overlays, which gain the chat list's Heartbeat label. */
  origins: SessionOriginResolvers;
  /** Mesh, once it runs. */
  meshCore: () => MeshCore | undefined;
  /** Where beat chats stay once their agent moved. */
  chatPlaces?: BeatChatPlaces;
  /** To-dos, for the gatherer, the prompt and due wakes. */
  todoPromises: TodoPromiseService;
  /** The turn port's space face a beat starts its turn through; `undefined` before startup wired it. */
  turnPort: () => SpaceTurnPort | undefined;
  /** The run record's kept watch fires a beat reads (one-wake §10.4 gap 4); `undefined` before startup. */
  watchItems?: () => WatchItemsPort | undefined;
  /** The versions of each agent's `HEARTBEAT.md`, and what they carry. */
  fileVersions?: FileVersionPort;
  /** How a beat's mark is read and a refusal it causes recorded, for its room raises. */
  turnMarks: Pick<MarkedRaisePort, 'readOutsideWords' | 'refused' | 'beatStartSources'> &
    ReadChatsRecorder;
}

/** What the composition root keeps. */
export interface HeartbeatsHandle {
  /** The runner, for tests and the loop watcher's `observe`. */
  runner: BeatRunner;
  /** Stop every timer, tick and subscription. */
  stop(): void;
}

/**
 * An agent's failed runs since a moment, read off the task tables. A refused run is
 * left out: its agent is told once, by a rule of its own (DOR-4545).
 *
 * @param db - The server's database.
 * @internal Exported for testing.
 */
export function ownRunReader(db: Db) {
  return (agentId: string, sinceIso: string | null): OwnRun[] =>
    db
      .select({
        id: pulseRuns.id,
        name: pulseSchedules.name,
        finishedAt: pulseRuns.finishedAt,
        createdAt: pulseRuns.createdAt,
      })
      .from(pulseRuns)
      .innerJoin(pulseSchedules, eq(pulseSchedules.id, pulseRuns.scheduleId))
      .where(
        and(
          eq(pulseSchedules.agentId, agentId),
          eq(pulseRuns.status, 'failed'),
          ...(sinceIso ? [gt(pulseRuns.createdAt, sinceIso)] : [])
        )
      )
      .orderBy(desc(pulseRuns.createdAt))
      .limit(20)
      .all()
      .map((row) => ({
        id: row.id,
        taskName: row.name,
        at: row.finishedAt ?? row.createdAt,
      }));
}

/**
 * Every gatherer this server runs.
 *
 * @param db - The database.
 * @param to-dos - The to-do service.
 * @param openWork - Lanes and chat activity, for open work gone quiet (DOR-3674).
 * @param watchItems - The run record's kept watch fires.
 */
function gatherersFor(
  db: Db,
  todoPromises: TodoPromiseService,
  openWork: OpenWorkReader,
  watchItems: () => WatchItemsPort | undefined
): GathererRegistry {
  return {
    addressed: createAddressedGatherer(db),
    watches: createWatchItemsGatherer(watchItems),
    todos: createTodosGatherer(todoPromises, openWork),
    schedules: createSchedulesGatherer(ownRunReader(db)),
    health: createHealthGatherer(db),
    workspace: createWorkspaceGatherer(),
  };
}

/**
 * An agent by mesh id, as heartbeats read it.
 *
 * @param mesh - Mesh, read lazily.
 */
function agentReader(mesh: () => MeshCore | undefined) {
  const agentOf = (id: string): BeatAgent | undefined => {
    const manifest = mesh()?.get(id);
    const projectPath = mesh()?.getProjectPath(id);
    if (!manifest || !projectPath) return undefined;
    return {
      id,
      name: manifest.displayName ?? manifest.name,
      runtime: manifest.runtime,
      projectPath,
    };
  };
  const list = (): BeatAgent[] =>
    (mesh()?.list() ?? [])
      .map((manifest) => agentOf(manifest.id))
      .filter((agent): agent is BeatAgent => agent !== undefined);
  return { get: agentOf, list };
}

/**
 * Build, wire and (when enabled) start heartbeats.
 *
 * @param deps - What the composition root hands over.
 */
export function startHeartbeats(deps: HeartbeatsWiringDeps): HeartbeatsHandle {
  // Without it a person's turn in a beat chat would never end the beat.
  const port = deps.turnPort();
  if (!port) throw new Error('Startup: the run record is not installed before startHeartbeats().');
  const { db } = deps;
  const store = new HeartbeatStore(db, deps.checkFreshChat);
  // A beat never counts as an agent's ordinary chat for lifting a file cap (DOR-3703).
  setBeatSessionSource((agentId) => store.beatSessionIds(agentId));
  // And a beat is a scheduled run in a task's run lineage (DOR-3703, MB2).
  setBeatChatLookup((ids) => store.beatSessionsAmong(ids));
  // Never on an agent computer, which beats only when its hub says (DOR-2940).
  const enabled = () => runsSchedules() && configManager.get('heartbeats').enabled;
  const chain = createReportsToChain({ get: (id) => deps.meshCore()?.get(id) });
  const ownerAccountId = () =>
    auditTrail()?.accounts.owner().accountId ?? OWNER_FALLBACK_ACCOUNT_ID;
  setRaiseRecipientCheck(createRecipientCheck(deps.meshCore, chain, ownerAccountId));
  setMarkedRaisePort({
    ...deps.turnMarks,
    teamOnly: (roomId) => deps.rooms.teamForReads(roomId) !== null,
  });
  const hours = () => resolveWorkingHours(configManager.get('profile'));
  const agents = agentReader(deps.meshCore);
  const isOwner = (id: string) => chain.canonical(id) === ownerAccountId();
  // A raise is answered by its reader posting in the DM it landed in; only the owner has one.
  const raises = new RaiseStore(db, {
    recipientAuthor: (to) => (isOwner(to) ? (deps.notifyDm?.operatorAuthorId() ?? null) : null),
  });
  const managerOf = (id: string) => chain.resolveManager(id).accountId;
  const isAgent = (id: string) => deps.meshCore()?.get(id) !== undefined;
  // One person per server today; their hours live in the owner's profile.
  const presenceOf = () => ({ hours: hours(), away: configManager.get('profile').away ?? null });
  const nameOf = (id: string) =>
    agents.get(id)?.name ?? configManager.get('profile').displayName ?? 'your manager';
  const triage = mountTriage({ db, raises, timezone: () => hours().timezone });
  const outbox = new BeatOutbox({
    store,
    raises,
    managerOf,
    chainPersonOf: (id) => chain.resolveChainPerson(id).accountId,
    isAgent,
    presenceOf,
    ...createDeliveries(deps, isOwner),
    agentOf: agents.get,
    enabled,
  });
  const openWork = createOpenWorkReader(db, { runs: port });
  const watchItems = deps.watchItems ?? (() => undefined);
  // "Nothing is running" (DOR-3675): one notice in the team room when no chat has run for 30 min
  // while work is open. It reads the same activity and lanes the beats do.
  const idleAlert = createIdleAlert({
    enabled,
    computerActivity: openWork.computerActivity,
    recentLaneCount: openWork.recentLaneCount,
    todoPromises: deps.todoPromises,
    rooms: deps.rooms,
  });
  const runner = new BeatRunner({
    store,
    agents,
    runtimeRegistered: (runtime) => runtimeRegistry.has(runtime),
    enabled,
    // An agent a person paused (spec `audit-trail` PR5) never beats.
    isPaused: (agentId) => agentPause()?.pausedAgent(agentId) !== undefined,
    hoursFor: () => hours(),
    gatherers: gatherersFor(db, deps.todoPromises, openWork.reader, watchItems),
    readKeptFire: (fireId, runId) => watchItems()?.readKeptFire(fireId, runId) ?? false,
    // Unreadable, nothing the prompt carried is taken as still kept: stale words never go.
    stillKept: (fireIds) => watchItems()?.stillKept(fireIds) ?? new Set(),
    todoPromises: deps.todoPromises,
    ...(deps.fileVersions ? { fileVersions: deps.fileVersions } : {}),
    ...(deps.chatPlaces ? { chatPlaces: deps.chatPlaces } : {}),
    launcher: createBeatTurnLauncher(
      deps.turnPort,
      deps.turnMarks.beatStartSources,
      deps.fileVersions
    ),
    outbox,
    reports: { raises, managerOf, isAgent, presenceOf, nameOf },
    ownTurnRunning: (agentId) => ownTurnRunning(port, agentId),
    lanesPending: (agent, at) =>
      lanesPending(agent, at, openWork.reader, store.beatSessionIds(agent.id)),
    resolveCwd: async (agent) => (await resolveSessionCwd({ agentPath: agent.projectPath })).cwd,
    triage: triage.port,
    accounts: createBeatAccounts(
      deps.turnPort,
      async (agentPath) => (await resolveSessionCwd({ agentPath })).cwd
    ),
  });
  const hub = new EventWakes({
    clock: systemClock,
    localDay: (_agentId, at) => zonedDay(new Date(at), hours().timezone),
    beat: (agentId, wake) => void runner.wake(agentId, wake),
    agentIdAt: (agentPath) => deps.meshCore()?.getByPath(agentPath)?.id,
    agentsForConnection: (connectionId) =>
      db
        .select({ agentId: agentConnectionAttachments.agentId })
        .from(agentConnectionAttachments)
        .where(eq(agentConnectionAttachments.connectionId, connectionId))
        .all()
        .map((row) => row.agentId),
    noteNewManager: (agentId, event) => {
      store.patchState(agentId, { newManager: 1 });
      const at = new Date(systemClock.now()).toISOString();
      queueManagerChange(
        {
          raises,
          managerOf,
          nameOf,
          exists: (id) => chain.names(id),
          canonical: (id) => chain.canonical(id),
        },
        {
          agentId,
          before: event.managerChange?.before ?? null,
          id: randomUUID(),
          oldLineId: randomUUID(),
          at,
        }
      );
    },
    refresh: (agentId) => void runner.refreshAgent(agentId),
  });
  const stopFollowing = follow(deps, port, {
    enabled,
    hub,
    outbox,
    idleAlert,
    runner,
    refreshAll: () => {
      // Report timers only: a profile write must not push back anyone's timed beat.
      for (const agent of agents.list()) void runner.refreshReport(agent.id);
    },
  });
  mountStatus(deps, { store, raises, managerOf, runner, agents, enabled, triage });
  // The team page's line for every waker that cannot wake (DOR-3641).
  setWakersOffReader(
    liveWakersOffReader({
      db,
      agents,
      store,
      chain,
      ownerAccountId,
      isOwner,
    })
  );
  const handle: HeartbeatsHandle = {
    runner,
    stop: () => {
      stopFollowing();
      openWork.stop();
      idleAlert.stop();
      triage.stop();
      setRaiseRecipientCheck(undefined);
      setMarkedRaisePort(undefined);
      setHeartbeatStatusReader(undefined);
      setHeartbeatPageReader(undefined);
      setHeartbeatMarkClearer(undefined);
      setWakersOffReader(undefined);
      hub.uninstall();
      outbox.stop();
      runner.stop();
    },
  };
  running = handle;
  return handle;
}

/**
 * Follow `heartbeats.enabled`, to-dos coming due, and turns that start in
 * a beat chat.
 *
 * @param deps - What the composition root handed over.
 * @param port - The space face, whose runs say when a turn's message reached the agent.
 * @param parts - The pieces to switch on and off.
 * @returns Stop following.
 */
function follow(
  deps: HeartbeatsWiringDeps,
  port: Pick<SpaceTurnPort, 'watch'>,
  parts: {
    enabled: () => boolean;
    hub: EventWakes;
    outbox: BeatOutbox;
    idleAlert: { start(): void; stop(): void };
    runner: BeatRunner;
    refreshAll: () => void;
  }
): () => void {
  const apply = (): void => {
    if (parts.enabled()) {
      parts.hub.install();
      parts.outbox.start();
      parts.idleAlert.start();
    } else {
      parts.hub.uninstall();
      parts.outbox.stop();
      parts.idleAlert.stop();
    }
    void parts.runner.refreshEnabled();
  };
  apply();
  const unobserveTodos = deps.todoPromises.observe((event) =>
    wakeAgent(event.todoPromise.agentId, { type: 'todo-due', eventId: event.todoPromise.id })
  );
  // A turn started by any other message in a beat chat is an ordinary turn (§7.2).
  // Read from the run record: a beat names its run by its message id before it
  // starts, so the beat's own run never reads as another message's.
  // Once per attempt: `watch` may hand over more than one reading of a run.
  const acted = new Map<string, string>();
  const unwatchTurns = port.watch((run) => {
    if (!wordsReachedAgent(run) || acted.get(run.sessionId) === attemptKey(run)) return;
    acted.set(run.sessionId, attemptKey(run));
    noteTurnStarted(run.sessionId, run.id);
  });
  const unwatchConfig = configManager.onChange((change) => {
    if (change.sections.includes('heartbeats')) apply();
    // New hours or a new away: every report timer reads them.
    if (change.sections.includes('profile')) parts.refreshAll();
  });
  return () => {
    unwatchTurns();
    unwatchConfig();
    unobserveTodos();
  };
}

/**
 * Mount the status route, the chat list's "Heartbeat" label, and what
 * `heartbeat_status` reads.
 *
 * @param deps - What the composition root handed over.
 * @param parts - What the status reads.
 */
function mountStatus(
  deps: HeartbeatsWiringDeps,
  parts: {
    store: HeartbeatStore;
    raises: RaiseStore;
    managerOf: (agentId: string) => string;
    runner: BeatRunner;
    agents: { get(id: string): BeatAgent | undefined };
    enabled: () => boolean;
    triage: TriageMount;
  }
): void {
  deps.origins.resolveBeatChats = beatChatResolver(deps.db);
  const isAgent = (id: string) => deps.meshCore()?.get(id) !== undefined;
  const status = (agentId: string, viewerIsOwner: boolean, days?: number) =>
    heartbeatStatus({
      agent: parts.agents.get(agentId),
      store: parts.store,
      raises: parts.raises,
      managerOf: parts.managerOf,
      runner: parts.runner,
      ...(deps.fileVersions ? { fileVersions: deps.fileVersions } : {}),
      enabled: parts.enabled(),
      runtimeRegistered: (runtime) => runtimeRegistry.has(runtime),
      isAgent,
      viewerIsOwner,
      checks: (agent, owner) => parts.triage.checks(agent, owner),
      measures: (agent) =>
        measureAgent(deps.db, {
          agentId: agent.id,
          agentPath: agent.projectPath,
          isAgent,
          now: Date.now(),
          ...(days !== undefined ? { days } : {}),
        }),
    });
  // The person's Heartbeat page (`heartbeat.view_page`); the owner alone sees held words.
  setHeartbeatPageReader({ status });
  // And the page's one way to clear what the file carries (`heartbeat.clear_file_mark`).
  setHeartbeatMarkClearer(
    deps.fileVersions && {
      agent: (agentId) => parts.agents.get(agentId),
      clear: (agentId, version) => deps.fileVersions!.clear(agentId, version),
    }
  );
  // An agent reads what anyone but the owner sees: no held words, no chat ids.
  setHeartbeatStatusReader({
    status: (agentId, days) => status(agentId, false, days),
    agentIdForPath: (agentPath) => deps.meshCore()?.getByPath(agentPath)?.id,
    recordBeatsRead: (caller, beatIds) =>
      deps.turnMarks.recordReadChats(caller, parts.store.beatChats(beatIds)),
  });
}

/** The heartbeats the composition root started, for {@link stopHeartbeats}. */
let running: HeartbeatsHandle | undefined;

/**
 * The heartbeats {@link startHeartbeats} started, or undefined before then and
 * after {@link stopHeartbeats}. Read by the test-only beat trigger
 * (`routes/test-heartbeat.ts`), which asks the real runner for a beat.
 */
export function runningHeartbeats(): HeartbeatsHandle | undefined {
  return running;
}

/**
 * Start no more beats, as DorkOS begins to shut down. What a turn still draining needs to end its
 * beat stays until {@link stopHeartbeats}.
 */
export function stopBeats(): void {
  running?.runner.stop();
}

/** Stop the heartbeats {@link startHeartbeats} started, at shutdown. */
export function stopHeartbeats(): void {
  running?.stop();
  running = undefined;
}
