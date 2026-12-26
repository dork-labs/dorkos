/**
 * Route dependencies for connectors, relay and sessions, heartbeats, the
 * session list broadcaster, deep health, the agent-created seam and the
 * permission service.
 *
 * @module startup/steps/core-routes
 */
import { setInstructionsReader } from '../../services/runtimes/context-preview/instructions-capability.js';
import { configManager } from '../../services/core/config-manager.js';
import {
  accessChangeReads,
  approvedByField,
} from '../../services/connectors/access/access-change-ledger.js';
import { writesBackStore } from '../../services/connectors/access/writes-back-store.js';
import path from 'node:path';
import { setStepUpExtensionRiskInputs } from '../../services/extensions/step-up/step-up-extension-risk.js';
import { useStepUpRiskLedgerFile } from '../../services/extensions/step-up/step-up-risk-ledger.js';
import { usePageStampKeyFile } from '../../services/extensions/step-up/page-stamp.js';
import type { ConnectorRoutesDeps } from '../../routes/connectors.js';
import { credentialStore } from '../../services/core/credential-provider.js';
import { ConnectorSessionAccessService } from '../../services/connectors/resources/session-access-service.js';
import { miniAppAccessFor } from '../../services/extensions/connections/extension-connections-ctx.js';
import {
  settledExtensionRecords,
  waitForExtensions,
} from '../../services/extensions/boot/extension-readiness.js';
import { mountRelayRoutes } from './relay-routes.js';
import { connectorEventMiniApps } from './capability-wiring/connector-event-mini-apps.js';
import type { SessionOriginResolvers } from '../../services/session/index.js';
import { getSessionStartedByStore } from '../../services/conversations/chat-origin/session-started-by-store.js';
import { getSessionTouchStore } from '../../services/conversations/chat-origin/session-touch-store.js';
import * as heartbeats from '../../services/heartbeats/index.js';
import { heartbeatTurnMarks } from './capability-wiring/heartbeat-turn-marks.js';
import { localBirthGuard } from '../computers/agent-run-starts.js';
import { getRunRecord, handOverTurn, turnPort } from '../../services/runs/index.js';
import { sessionListBroadcaster } from '../../services/session/catalog/session-list-broadcaster.js';
import { wireSessionVisibility } from '../../services/record/audit/index.js';
import { recordAudit } from '../../services/record/audit/audit-trail.js';
import { applyTrackerItemsLive } from '../../services/session/fleet/flow-run-link.js';
import { startProjectRegistry } from '../../services/projects/project-feeds.js';
import { projectRegistry } from '../../services/projects/project-registry.js';
import { roomSessionPlace } from '../../services/rooms/repo/room-turn-place.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { levelReachFor } from './level-reach.js';
import { createAgentLevelReader } from '../../services/core/permissions/agent-level.js';
import { setAgentPermissionViews } from '../../services/core/permissions/agent-permission-views.js';
import { setPermissionWrites } from '../../services/core/permissions/doors/permission-write-capabilities.js';
import { writerForDecisionPass } from '../../routes/permissions.js';
import {
  defaultsPatchRaises,
  presetRaises,
} from '../../services/core/auth/sessions/network-raise-guard.js';
import { resolveAgentRuntimeType } from '../../services/runtimes/shared/resolve-agent-runtime-type.js';
import { logger } from '../../lib/logger.js';
import { subscribeRuntimeTurns } from '../../services/session/runtime-turns/runtime-turn.js';
import { withIntegrity } from '../../services/marketplace/lib/integrity/verify-install.js';
import { scanInstallationsAcrossScopes } from '../../services/marketplace/installed-scanner.js';
import { installedGitProtection } from '../../lib/git-safety.js';
import { debugReader, type DebugDeps } from '../../routes/debug.js';
import { setDebugReader } from '../../services/core/runtime-doors/debug-read-capabilities.js';
import type { ShapeScheduleServiceLike } from '../../services/shapes/apply-shape.js';
import { ShapeScheduleService } from '../../services/shapes/shape-schedule-service.js';
import { createEveryAgentArrivalReaction } from '../../services/connectors/every-agent-activity.js';
import {
  createArrivalStep,
  createPermissionService,
  seedPersonSetOnBoot,
} from '../../services/core/permissions/index.js';
import { ownerMadeRecord } from '../../services/core/owner-made.js';
import { wireOutsideText } from './permissions/outside-text-wiring.js';
import { wireTrustedSourceWrites } from './permissions/trusted-sources-wiring.js';
import {
  setOnAgentCreated,
  type CreatedAgentInfo,
  notifyAgentCreated,
} from '../../services/core/agent-created-hook.js';
import { joinTeamRoom } from '../../services/rooms/ensure-team-room.js';
import { fenceRoomOrigins } from '../../services/rooms/agent-facing-room-name.js';
import { getBridgeStore } from '../../services/rooms/index.js';
import { runAgentCreatedProjection } from '../../services/harness/project-on-agent-created.js';
import { rebindShapeSchedulesForAgent } from '../../services/shapes/rebind-schedules.js';
import { listInstalledShapeManifests } from '../../services/shapes/shape-services.js';
import type { AdoptedAgent } from '@dorkos/mesh';
import type { WireCoreStoresResult } from './core-stores.js';
import type { WireConnectorEventsAndApprovalsResult } from './connector-events-approvals.js';
import type { WireConnectorServicesResult } from './connector-services.js';
import type { OpenConfigAndDatabaseResult } from './config-and-database.js';
import type { WireDocDeliveryResult } from './doc-delivery.js';
import type { WireMcpTasksAndSkillsResult } from './mcp-tasks-skills.js';
import type { StartSearchRelayAndMeshResult } from './search-relay-mesh.js';
import type { WireRoomsResult } from './rooms.js';
import type { WireTeamRoomAndRelayAdaptersResult } from './team-room-relay-adapters.js';
import type { WireSessionServicesResult } from './session-services.js';
import type { ClaimDataDirectoryResult } from './data-directory.js';
import type { ServerRefs } from '../server-refs.js';
import { appScreenRunsIn } from '../../routes/app-screen-runs.js';
import { personSessionRequired } from '../../services/core/auth/gate-policy.js';
import { wireConnectorSpending } from '../../services/connectors/spending/spending-port.js';
import { personActivityActor } from '../../services/record/activity/activity-actor.js';
import { connectorStoreUnavailable } from '../../routes/connector-owner-boundary.js';
import { wireSessionListSpaceView, wireSessionRelayStep } from '../space-views.js';

/** What {@link mountCoreRoutes} reads from the startup steps before it. */
export interface MountCoreRoutesInput {
  connectorOwner: WireCoreStoresResult['connectorOwner'];
  connectorBootstrapper: WireConnectorEventsAndApprovalsResult['connectorBootstrapper'];
  connectorEventSubscriptions: WireConnectorEventsAndApprovalsResult['connectorEventSubscriptions'];
  connectorEventService: WireConnectorServicesResult['connectorEventService'];
  connectorEventGrants: WireConnectorServicesResult['connectorEventGrants'];
  connectorEventSettings: WireConnectorEventsAndApprovalsResult['connectorEventSettings'];
  managedEventConsent: WireConnectorServicesResult['managedEventConsent'];
  connectorRegistry: WireCoreStoresResult['connectorRegistry'];
  connectorManagementReviews: WireConnectorServicesResult['connectorManagementReviews'];
  connectorReconciliation: WireConnectorServicesResult['connectorReconciliation'];
  connectorOperatorQueries: WireConnectorServicesResult['connectorOperatorQueries'];
  catalogLogos: WireConnectorServicesResult['catalogLogos'];
  connectorAuthenticationFlows: WireConnectorServicesResult['connectorAuthenticationFlows'];
  connectorLifecycle: WireConnectorServicesResult['connectorLifecycle'];
  connectorProgramPrincipals: WireConnectorServicesResult['connectorProgramPrincipals'];
  db: OpenConfigAndDatabaseResult['db'];
  sessionConnectorAttachmentStore: WireCoreStoresResult['sessionConnectorAttachmentStore'];
  connectorHolds: WireDocDeliveryResult['connectorHolds'];
  deps: WireMcpTasksAndSkillsResult['deps'];
  mountedRouters: string[];
  relayEnabled: StartSearchRelayAndMeshResult['relayEnabled'];
  activityService: WireCoreStoresResult['activityService'];
  roomStore: WireRoomsResult['roomStore'];
  roomService: WireRoomsResult['roomService'];
  roomAuthors: WireRoomsResult['roomAuthors'];
  notifyDm: WireTeamRoomAndRelayAdaptersResult['notifyDm'];
  todoPromises: WireSessionServicesResult['todoPromises'];
  auditAccounts: WireCoreStoresResult['auditAccounts'];
  dorkHome: ClaimDataDirectoryResult['dorkHome'];
  roomWorktrees: WireRoomsResult['roomWorktrees'];
  docChannelMetrics: WireConnectorEventsAndApprovalsResult['docChannelMetrics'];
  arrivalRecord: WireSessionServicesResult['arrivalRecord'];
  personSetPermissions: WireSessionServicesResult['personSetPermissions'];
  teamRoomDeps: WireTeamRoomAndRelayAdaptersResult['teamRoomDeps'];
  momentDetectors: WireTeamRoomAndRelayAdaptersResult['momentDetectors'];
  permissionObserver: WireSessionServicesResult['permissionObserver'];
}

/**
 * Fill in the connector, relay, session and permission route dependencies.
 *
 * @param refs - The server's live references, which shutdown reads.
 * @param built - What the steps before this one built.
 */
export function mountCoreRoutes(refs: ServerRefs, built: MountCoreRoutesInput) {
  const {
    connectorOwner,
    connectorBootstrapper,
    connectorEventSubscriptions,
    connectorEventService,
    connectorEventGrants,
    connectorEventSettings,
    managedEventConsent,
    connectorRegistry,
    connectorManagementReviews,
    connectorReconciliation,
    connectorOperatorQueries,
    catalogLogos,
    connectorAuthenticationFlows,
    connectorLifecycle,
    connectorProgramPrincipals,
    db,
    sessionConnectorAttachmentStore,
    connectorHolds,
    deps,
    mountedRouters,
    relayEnabled,
    activityService,
    roomStore,
    roomService,
    roomAuthors,
    notifyDm,
    todoPromises,
    auditAccounts,
    dorkHome,
    roomWorktrees,
    docChannelMetrics,
    arrivalRecord,
    personSetPermissions,
    teamRoomDeps,
    momentDetectors,
    permissionObserver,
  } = built;
  // Every `/api/connectors` group, served from the Hono `/api` app in the
  // order `routes/connectors.ts` explains. Saving a vendor key reloads its
  // provider live (no restart). Program execution joins once the capability
  // registry is composed, further down.
  const connectorOwnerBoundary = {
    resolveOwner: () => connectorOwner,
    loginEnabled: personSessionRequired,
  };
  // The monthly spend limit on paid app actions (DOR-4204 PR 2): one meter for the spending
  // capabilities, the gate and the broker, read through `connectorSpending()`.
  wireConnectorSpending(db, activityService, personActivityActor());
  // The owner's access doors on the mount (DOR-4978) and the writes-back switch's hand route,
  // bound here so neither holds db.
  const switchStore = writesBackStore(db);
  // Behind the extensions' ready gate over HTTP; a read that still finds the
  // first extension scan running fails rather than answer "no mini apps".
  const miniAppAccess = () =>
    miniAppAccessFor(() => settledExtensionRecords(refs.extensionManager));
  const connectionAccessDeps = {
    ledger: accessChangeReads(db),
    writesBack: switchStore,
    miniAppAccess,
    sessionAccess: new ConnectorSessionAccessService({
      db,
      query: connectorOperatorQueries,
      overrides: sessionConnectorAttachmentStore,
    }),
    audit: recordAudit,
  };
  const connectorRoutes: ConnectorRoutesDeps = {
    providers: { bootstrapper: connectorBootstrapper, credentialStore },
    events: {
      store: connectorEventSubscriptions,
      subscriptions: connectorEventService,
      grants: connectorEventGrants,
      settings: connectorEventSettings,
      managed: managedEventConsent,
      miniApps: connectorEventMiniApps(refs, dorkHome, db),
      ...connectorOwnerBoundary,
    },
    management: {
      registry: connectorRegistry,
      reviews: connectorManagementReviews,
      ...connectorOwnerBoundary,
    },
    resources: {
      query: connectorOperatorQueries,
      logos: catalogLogos,
      authentication: connectorAuthenticationFlows,
      lifecycle: connectorLifecycle,
      ...connectorOwnerBoundary,
    },
    holds: { holds: connectorHolds },
    // A person's per-app switch; never reachable by an agent (DOR-4794).
    writesBack: { ...connectorOwnerBoundary, store: switchStore, activity: activityService },
    // Read at request time: the extension manager starts after these routes.
    miniAppAccess: { access: miniAppAccess, ...connectorOwnerBoundary },
  };
  deps.connectors = connectorRoutes;
  // The account-decision and connector-program bars and the connector store's 503 for the
  // capabilities that declare them, on their REST paths and on `/invoke` (DOR-4978).
  deps.capabilityPorts = {
    accountDecision: connectorOwnerBoundary,
    connectorProgram: { ...connectorOwnerBoundary, programPrincipals: connectorProgramPrincipals },
    prechecks: { 'connector-store': () => connectorStoreUnavailable(connectorRegistry) },
  };
  mountedRouters.push('connectors');

  // Relay routes, only when Relay is enabled and started.
  if (relayEnabled && refs.relayCore) mountRelayRoutes(refs, built);

  // Session-origin overlays (session-origin-legibility, team-room-home §D2.3):
  // two narrow batched lookups, mirroring the meshCore/relayCore pattern. Each
  // is its own read rather than a widening of any bag: a session list asks one
  // question of the rooms domain ("is this id a room's turn?") and one of Tasks
  // ("is this id a scheduled run?"), and answering them must not drag either
  // store into the session router's imports. A Tasks-disabled install leaves
  // the second unset, which both overlays treat as a safe no-op.
  //
  // Wired to the session routes (`deps.sessions`) AND to the global session-list
  // stream below, because both produce client-visible session rows and a room
  // turn must read the same way whichever one a client heard it from (DOR-1141).
  const origins: SessionOriginResolvers = {};
  if (refs.taskStore) {
    origins.resolveTaskOrigins = (sessionIds: string[]) =>
      refs.taskStore!.resolveTaskOrigins(sessionIds);
  }
  // A bridged group nobody renamed is labelled as every agent surface names it (DOR-4453).
  origins.resolveRoomOrigins = (sessionIds: string[]) =>
    fenceRoomOrigins(roomStore.resolveRoomOrigins(sessionIds), roomStore, getBridgeStore());
  // Who started a chat (spec `flow-multiproject` §7.7): the third overlay, a
  // batched read of `session_started_by`, and the extension names its first
  // line says.
  origins.resolveStartedBy = (sessionIds: string[]) =>
    getSessionStartedByStore()?.getMany(sessionIds) ?? new Map();
  origins.extensionNameOf = (extensionId: string) =>
    refs.extensionManager?.get(extensionId)?.manifest.name ?? extensionId;
  // What you did in each chat (spec `your-activity-first` D5), set before the broadcaster takes
  // its resolvers, so the live stream carries it exactly as the routes do.
  origins.resolveTouches = (sessionIds: string[]) =>
    getSessionTouchStore()?.resolve(sessionIds) ?? new Map();
  // Agents wake on a beat or an event (spec `heartbeats`); sets the beat-chat label resolver.
  heartbeats.startHeartbeats({
    checkFreshChat: localBirthGuard(),
    origins,
    db,
    meshCore: () => refs.meshCore,
    rooms: roomService,
    roomAuthors,
    notifyDm,
    relay: () => refs.relayChannelDeps,
    todoPromises: todoPromises.service,
    // A beat starts its turn through the turn port, and waits there for a free slot (T8).
    turnPort,
    // A watch fire for a beat's chat waits for its next beat, which reads it once (one-wake §10.4 gap 4).
    watchItems: () => getRunRecord()?.wakes,
    turnMarks: heartbeatTurnMarks,
  });
  sessionListBroadcaster.setOriginResolvers({ ...origins });
  // Who may read each session's transcript (spec `audit-trail` §3.4): an
  // agent sees agent work, never a person's own chat.
  const { resolveTaskOrigins, resolveStartedBy } = origins;
  wireSessionVisibility({ db, accounts: auditAccounts, resolveTaskOrigins, resolveStartedBy });
  // And the session-list stream reads that rule from the space side (§5.12).
  wireSessionListSpaceView();
  // Live session upserts carry the flow items a chat works on, exactly as
  // `GET /api/sessions` does, so the first upsert after a list read no longer
  // wipes them from the client's cache (spec `flow-multiproject` §6.8, D10).
  // The live variant never runs git: a folder not resolved yet is resolved in
  // the background and its next event carries the items.
  sessionListBroadcaster.setTrackerItemsOverlay(applyTrackerItemsLive);

  // The project registry's feeds (spec `flow-multiproject` §6.1): seeded from
  // agents, workspaces and installs, then fed by every live session. Its store
  // was attached right after the database opened.
  startProjectRegistry(projectRegistry, {
    dorkHome,
    agentPaths: () => refs.meshCore?.listWithPaths().map((agent) => agent.projectPath) ?? [],
    workspaceSources: () =>
      refs.managedWorkspaces?.list().map((workspace) => workspace.source) ?? [],
  });

  // Which room an Ask came from, for the two surfaces that answer that question:
  // the live fan-out of `interaction_pending`, and the list a window reads on
  // mount. Both take the ledger as a PORT — neither the broadcaster nor the
  // session routes may reach into the rooms domain — so this one line is where
  // the rooms half of a fleet-wide prompt is decided.
  sessionListBroadcaster.setRoomBindings(roomStore.sessionLedger);

  // And where a room conversation RUNS, for the other surface that can start a
  // turn in one: the app's `POST /api/sessions/:id/messages` (DOR-1624). Same
  // port doctrine as the line above — the session route asks a room question
  // without importing a room type — and the same three reads the room-turn path
  // makes, so both answer the one worktree.
  refs.roomSessionPlacePort = roomSessionPlace({
    bindings: roomStore.sessionLedger,
    authors: roomAuthors,
    seatBirth: roomStore.roomSeatBirth.bind(roomStore),
    worktrees: () => roomWorktrees,
    sessionRuntime: (sessionId) => runtimeRegistry.resolveForSession(sessionId),
  });

  // The session relay, with the session routes' origin lookups (B2).
  wireSessionRelayStep({ meshCore: () => refs.meshCore, origins });

  // Wire global session-list discovery → unified SSE stream (ADR-0265/0266).
  // ALWAYS ON: fans every registered runtime's transition-only session-list
  // stream (session_upserted/session_removed/session_status) onto /api/events
  // (ADR-0310 fan-in). This layer adds no poll of its own; a runtime beneath it
  // may still run one, and the Claude Code adapter now does — a reconcile sweep
  // that re-reads its projects directories because chokidar drops what happens
  // while it is attaching (DOR-577). It changes nothing here: the sweep is a
  // source of rescans, and what reaches this fan-in is still transitions only.
  // Started here because all runtimes are registered by this point.
  // The registry is passed as the settings store too: every broadcast session
  // carries the operator's persisted mode/model, so a client refreshing its
  // list from this stream agrees with GET /api/sessions (DOR-463).
  sessionListBroadcaster.start(runtimeRegistry.listRuntimes(), runtimeRegistry);
  logger.info('[SessionList] Discovery broadcaster started');

  // Project turns the agent starts on its own onto the session's durable stream
  // (spec `warm-process-lifecycle` D6). A warm process keeps working after a
  // reply ends — a background helper finishes and its report is delivered — and
  // without this those words are read off the stream and dropped, so the person
  // watches a finished turn and never learns what their agent said next.
  //
  // Here for the same reason the broadcaster is: every runtime is registered by
  // this point, and a runtime that cannot produce such a turn omits the hook and
  // subscribes to nothing.
  for (const runtime of runtimeRegistry.listRuntimes()) subscribeRuntimeTurns(runtime);

  // Mesh routes if MeshCore initialized successfully (always-on, ADR-0062)
  // taskStore/relayCore power topology enrichment (relay badges, task counts);
  // when a subsystem is disabled the routes degrade to safe defaults.
  if (refs.meshCore) {
    deps.mesh = {
      meshCore: refs.meshCore,
      taskStore: refs.taskStore,
      relayCore: refs.relayCore,
      activity: activityService,
    };
    mountedRouters.push('mesh');
  }
  // The session routes' reads: the registry `/recent` resolves agent project
  // paths from (DOR-329), the room ports, and the same origin overlays the
  // session-list stream carries, so a room turn reads the same either way
  // (DOR-1141).
  deps.sessions = {
    ...origins,
    meshCore: refs.meshCore,
    roomSessionBindings: roomStore.sessionLedger,
    roomSessionPlace: refs.roomSessionPlacePort,
    // A message from the chat box starts its turn through the turn port (T6c).
    turns: { handOver: (input) => handOverTurn(input), port: turnPort },
    // An app's "opened by" mark on a canvas names only an app whose screens
    // run (DOR-3293), answered by the extension manager's own records.
    appScreenRuns: (id) =>
      refs.extensionManager ? appScreenRunsIn(refs.extensionManager)(id) : false,
  };

  // Deep health (`GET /api/health/deep`) — the checks `dorkos doctor --deep`
  // cannot run from outside because they need this process's own view of rooms,
  // messaging, integrations, and agents. Handed over as one bag of narrow reads,
  // set after every subsystem above has had its chance to start; whatever is off
  // simply reports its checks skipped. Nothing here runs until a request asks.
  deps.deepHealth = {
    dorkHome,
    roomSessions: roomStore,
    // The boot sweep's own probe, so the two cannot disagree (DOR-805).
    // Undefined without the claude-code runtime, and the check then says it was
    // skipped rather than judging every binding with nothing to judge it by.
    roomBindingTranscripts: refs.roomBindingTranscripts,
    relay: refs.relayCore,
    adapters: refs.adapterManager,
    mesh: refs.meshCore,
    // An absent subsystem cannot say why it is absent, and "you never turned
    // this on" and "this was meant to be running and crashed" want opposite
    // reactions. Both catches above leave the object undefined, so the reason
    // has to be reconstructed here from what was asked for.
    relayFailedToStart: relayEnabled && !refs.relayCore,
    adaptersFailedToStart: relayEnabled && Boolean(refs.relayCore) && !refs.adapterManager,
    meshFailedToStart: !refs.meshCore,
    // Every installation, verified against what was installed (DOR-2197): the
    // same one-entry-per-installation scan the Installed view lists.
    installedPackages: {
      listIntegrity: async () => {
        const scopes = (refs.meshCore?.listWithPaths() ?? []).map((a) => ({
          projectPath: a.projectPath,
          id: a.id,
          name: a.displayName ?? a.name,
        }));
        const verified = await withIntegrity(await scanInstallationsAcrossScopes(dorkHome, scopes));
        return verified.map(({ name, integrity }) => ({ name, integrity }));
      },
    },
    // The same once-per-process read the startup warning logged (DOR-2326).
    gitProtection: installedGitProtection,
  };

  // The same live reads, for the diagnostic reads the capability mount serves on
  // `GET /api/debug/*` (DOR-4978). A separate bag from the one
  // above and deliberately so: deep health ANSWERS questions ("is anything
  // broken?"), and this one hands over raw state for a person to read. They
  // overlap today; conflating them would mean a new debug read could only be
  // added by widening the health checks' dependency surface.
  const debugDeps = {
    docChannelMetrics,
    roomSessions: roomStore,
    // The SAME probe object the boot sweep and the deep health check hold, so
    // the raw debug read and the doctor cannot say different things about one
    // binding without the response naming why (DOR-1780).
    roomBindingTranscripts: refs.roomBindingTranscripts,
    transcriptProjectRoots: () =>
      refs.claudeRuntime?.getTranscriptReader().getProjectsRootSet() ?? [],
    ...(refs.relayCore ? { relayTraceStore: refs.traceStore } : {}),
  } satisfies DebugDeps;
  setDebugReader(debugReader(() => debugDeps));

  // Shape schedule service — file-first schedule creator + re-binder the Shape
  // apply flow and the agent-create seam share. Built here (not just inside the
  // marketplace block below) so the agent-create re-bind works even when the
  // extension manager is off. Degrades to a no-op stub when Tasks is disabled.
  const shapeScheduleService: ShapeScheduleServiceLike =
    refs.taskStore && refs.taskRegistrar
      ? new ShapeScheduleService({
          taskStore: refs.taskStore,
          registrar: refs.taskRegistrar,
          meshCore: refs.meshCore,
          dorkHome,
          logger,
        })
      : {
          listSchedules: () => [],
          createSchedule: async () => ({ created: false, reason: 'schedules-disabled' }),
          rebindSchedule: async () => undefined,
          deleteSchedulesForShape: async () => [],
        };

  // The agent-created seam (module-level, registered once at bootstrap): every
  // creation path — HTTP routes, MCP create_agent, marketplace agent install —
  // notifies it via `createAgentWorkspace` / the register route. Reaction: when
  // a new agent is created/registered, re-target any Shape schedule that was
  // created global/disabled because this agent was missing (spec item 3). The
  // 15-minute Linear tick turns on the moment "Linear Keeper" is created — no
  // re-apply. The notify is awaited (so creation responses reflect the settled
  // re-bind) but failures are swallowed at the seam; creation never fails
  // because this reaction threw. A schedule silently starting to run is
  // consequential, so a successful re-bind also lands in the activity feed.
  // Two independent reactions ride this one seam, and the room join goes first
  // because it is the one a person sees: a new agent is in your team room by
  // the time the creation response lands, without a restart (team-room-home
  // spec D3.1). It swallows its own failures, so a room that could not seat the
  // agent never costs the Shape re-bind below. Marking the moment comes straight
  // after the seat and in that order deliberately: "tangerines joined your team"
  // is a line about a member of the room, so the roster is settled before the
  // room says so (team-room-home spec D5.1).
  const announceEveryAgentInheritance = createEveryAgentArrivalReaction({
    activity: activityService,
    everyAgentGrants: () => connectorOperatorQueries.everyAgentGrants(connectorOwner),
  });
  // Set once the permission service exists, below. Every arrival path
  // (create, the register route, the mesh_register tool, a discovery scan)
  // reaches the listener, so this is where an arriving folder's own
  // permission settings are screened (review D1).
  const arrivalScreen: { run?: (agentId: string) => Promise<{ written: boolean }> } = {};
  const onArrival = createArrivalStep({
    arrivals: arrivalRecord,
    screen: () => arrivalScreen.run,
    logger,
  });
  setOnAgentCreated(async (agent: CreatedAgentInfo) => {
    // Marks the agent pending before anything awaits, so every reader narrows
    // its folder's settings until the screened ones are in its file.
    await onArrival(agent.id);
    joinTeamRoom(teamRoomDeps, agent.path);
    // Every arrival path funnels here, so this is where an agent that inherits
    // apps shared with every agent is announced — never silently (ADR
    // 260926-192625). A failure must not fail the arrival.
    await announceEveryAgentInheritance(agent).catch((err: unknown) =>
      logger.warn('[Connectors] Could not record every-agent inheritance', { err })
    );
    momentDetectors.agentCreated(agent);
    // Migrate anything this agent's project still keeps in the old shape, then
    // watch its `.agents/skills/` — NOW rather than at the next restart. Boot
    // used to be the only place roots were attached, so a schedule shipped with
    // a just-installed agent was invisible for the rest of the process's life.
    // Awaited so the roots are live before the Shape re-bind below writes into
    // them.
    await refs.attachAgentTaskRoots?.(agent.path, agent.id);
    // Set the PROJECT up for the agent tool DorkOS runs there. Pointing an agent
    // at a repository used to trigger nothing at all, so a project that had only
    // ever run another tool got a managed session that had never read its own
    // `AGENTS.md` (DOR-1901). Awaited, so the registration response reflects a
    // tree that is already set up; it swallows its own failures, and stands down
    // for a workspace the create pipeline built (it projects that one itself,
    // and would lose the write-if-absent race to this), for agent homes, and
    // for anything outside the boundary.
    await runAgentCreatedProjection(agent, { dorkHome });
    const rebound = await rebindShapeSchedulesForAgent(agent, {
      listShapes: () => listInstalledShapeManifests(dorkHome),
      scheduleService: shapeScheduleService,
    });
    if (rebound.length === 0) return;
    logger.info(`[Shapes] Re-bound ${rebound.length} schedule(s) to new agent '${agent.name}'`, {
      schedules: rebound,
    });
    const agentLabel = agent.displayName ?? agent.name;
    await activityService.emit({
      actorType: 'system',
      actorLabel: 'DorkOS',
      category: 'tasks',
      eventType: 'tasks.schedules_rebound',
      resourceType: 'agent',
      resourceId: agent.id,
      resourceLabel: agentLabel,
      summary:
        rebound.length === 1
          ? `Turned on a scheduled task for ${agentLabel}`
          : `Turned on ${rebound.length} scheduled tasks for ${agentLabel}`,
      linkPath: '/tasks',
      metadata: { schedules: rebound },
    });
  });

  // The fourth way an agent arrives: a discovery scan walks past a
  // `.dork/agent.json` this machine had never registered, and adopts it. That
  // agent used to sit outside the team room until the next boot's backfill
  // picked it up (DOR-1042). Mesh fires this ONLY on the pass that first
  // registers an id — never on a re-scan of an agent it already knows, never on
  // a relocation, and never on a refused duplicate — so the seat is taken once
  // and stays taken. Fire-and-forget: the scan is a background walk with nobody
  // waiting on a response, and `notifyAgentCreated` swallows its own failures,
  // so the promise cannot reject.
  //
  // `origin: 'registered'` is the load-bearing word. A scan finding a directory
  // is DorkOS updating its own records, not a person adding a teammate, so this
  // takes the seat silently — a scan that adopts a folder full of agents must
  // not spend the quiet hour announcing whichever one the walk reached first.
  refs.meshCore?.onAgentAdopted(
    (agent: AdoptedAgent) => void notifyAgentCreated({ ...agent, origin: 'registered' })
  );

  // Managed-MCP OAuth loopback callback (DOR-942) — the `redirect_uri` the
  // operator's browser lands on after authorizing a server, served by the Hono
  // app beside the agents group; the sign-in itself is driven by the
  // `mcp.signin`/`mcp.poll_signin` capabilities, not a route.
  if (refs.agentMcpOAuthService) deps.mcpOAuth = refs.agentMcpOAuthService;

  // Permissions (spec `agent-permissions` D10): the one way in for what agents
  // may do. Served by the Hono app, beside the agents group under
  // `/api/agents`. The registry is read lazily: it is composed after the
  // routes are handed over.
  // The one owner of every permission write (spec `agent-permissions` D10):
  // the permissions pages and the request card's Always allow both write here.
  const permissionService = createPermissionService({
    config: configManager,
    mesh: () => refs.meshCore,
    registry: () => refs.capabilityRegistry,
    activity: activityService,
    observer: permissionObserver,
    arrivals: arrivalRecord,
    personSet: personSetPermissions,
    levelReach: levelReachFor(db, configManager),
  });
  // The owner's trusted sources (spec `fewer-asks` §7.2).
  wireTrustedSourceWrites(db, activityService);
  // Outside text (spec `fewer-asks` §7.1): the person-only writes, and the switch the mark reads.
  wireOutsideText({
    config: configManager,
    mesh: () => refs.meshCore,
    registry: () => refs.capabilityRegistry,
    observer: permissionObserver,
    arrivals: arrivalRecord,
    personSet: personSetPermissions,
    activity: activityService,
    audit: recordAudit,
  });
  // The person-set floor is seeded once, on the first boot that has it, from
  // what each agent's file holds and what the history says a person set
  // (DOR-3107). Run by the caller once the capability registry is composed, so
  // the seed compares against the same action catalog the live reader does.
  // Until it lands every agent's floor is the defaults.
  const seedPersonSet = (): Promise<void> =>
    seedPersonSetOnBoot({
      personSet: personSetPermissions,
      mesh: () => refs.meshCore,
      activity: activityService,
      config: configManager,
      registry: () => refs.capabilityRegistry,
    }).catch((err: unknown) =>
      logger.warn('[Permissions] could not seed what a person set for each agent', {
        err: err instanceof Error ? err.message : String(err),
      })
    );
  arrivalScreen.run = (agentId) => permissionService.screenArrivedAgent(agentId);
  // A screen interrupted by a restart, or one whose write failed, is retried
  // now; its agent stays narrowed until one lands.
  for (const agentId of arrivalRecord.pendingIds()) {
    if (!refs.meshCore?.get(agentId)) {
      arrivalRecord.clear(agentId);
      continue;
    }
    void arrivalScreen
      .run(agentId)
      .then((screened) => {
        if (screened.written) arrivalRecord.clear(agentId);
      })
      .catch(() => undefined);
  }
  // An agent that leaves is forgotten by these records, so a later folder
  // reusing its id is screened as the newcomer it is, and is not owner-made.
  refs.meshCore?.onUnregister((agentId) => {
    arrivalRecord.clear(agentId);
    void permissionObserver.forget(agentId);
    ownerMadeRecord()?.forget(agentId);
  });
  deps.permissions = { permissions: permissionService };
  mountedRouters.push('permissions');
  // One agent's permissions, the profile's Level row (the launch rule itself) and the
  // permission history, on the mount.
  // The preset, the defaults and an Undo, on the mount too (DOR-4978).
  setPermissionWrites({
    permissions: permissionService,
    writerFor: writerForDecisionPass,
    presetRaises,
    defaultsPatchRaises,
  });
  setAgentPermissionViews({
    permissions: permissionService,
    activity: activityService,
    readLevel: createAgentLevelReader({
      agentPath: (agentId) =>
        refs.meshCore?.listWithPaths().find((agent) => agent.id === agentId)?.projectPath,
      runtimeType: resolveAgentRuntimeType,
      capabilities: (type) =>
        runtimeRegistry.has(type) ? runtimeRegistry.get(type).getCapabilities() : undefined,
    }),
  });

  // What every agent is told, and what one agent will be told, for a person
  // (spec `context-viewer` phase 3). Read only.
  deps.agentInstructions = {
    agentPath: (agentId) =>
      refs.meshCore?.listWithPaths().find((agent) => agent.id === agentId)?.projectPath,
    runtimeType: resolveAgentRuntimeType,
    meshCore: () => refs.meshCore ?? undefined,
  };
  mountedRouters.push('agent-instructions');
  setInstructionsReader({
    meshCore: () => refs.meshCore ?? undefined,
    runtimeType: resolveAgentRuntimeType,
  });
  // "Confirm it's you" stays off while a loaded mini app is in an agent's
  // folder or changed since it was approved (DOR-3234). Read per request.
  // The ledger remembers a risk that cleared while a tab stayed open, across restarts.
  useStepUpRiskLedgerFile(path.join(dorkHome, 'step-up', 'risk-ledger.json'));
  // Pages this server sends carry a stamp signed with this key (DOR-5026).
  usePageStampKeyFile(path.join(dorkHome, 'step-up', 'page-stamp.key'));
  // Until the first extension scan is done the records are unknown: a step-up
  // waits for it, and a read that still finds it running fails, never "none".
  const stepUpRisksReady = async () =>
    !refs.extensionManager || (await waitForExtensions(refs.extensionManager)) !== 'starting';
  setStepUpExtensionRiskInputs(
    () => ({
      records: settledExtensionRecords(refs.extensionManager),
      extensions: configManager.get('extensions') ?? { approvedToRun: [], approvedSources: {} },
      agents: (refs.meshCore?.listWithPaths() ?? []).map((agent) => ({
        path: agent.projectPath,
        name: agent.displayName ?? agent.name,
      })),
    }),
    stepUpRisksReady
  );

  // Always mounted — not behind any feature flag.
  // ADR-0043: pass meshCore (when available) so writes sync to Mesh DB cache.
  // The confirmation provider is composed further down this boot, inside the
  // marketplace block; read lazily so an agent's template creation raises a card
  // once it exists and fails closed until then (DOR-2325).
  deps.agents = {
    meshCore: refs.meshCore,
    activity: activityService,
    confirmationProvider: () => refs.templateConfirmationProvider,
    marketplace: () => refs.agentPackageInstaller,
  };
  return {
    connectorOwnerBoundary,
    connectorRoutes,
    connectionAccessDeps,
    // Who approved an agent's request, for the owner's request doors on the mount (DOR-4978).
    connectorAgentApprovals: (requestId: string) => approvedByField(db, requestId),
    shapeScheduleService,
    permissionService,
    seedPersonSet,
  };
}

/** What {@link mountCoreRoutes} hands the steps after it. */
export type MountCoreRoutesResult = ReturnType<typeof mountCoreRoutes>;
