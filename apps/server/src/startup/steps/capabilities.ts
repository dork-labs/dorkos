/**
 * The capability registry and what reads it: extension agent tools, approval
 * subject resolvers, the tier gate, trust-stop changes and connector program
 * execution.
 *
 * Moved out of `index.ts` unchanged; it runs at the same point in `start()`.
 *
 * @module startup/steps/capabilities
 */
import { runtimeHiddenToolNames } from '../agent-tool-reach/loopback-hidden-tools.js';
import { agentToolsServer } from '../agent-tool-reach/agent-tools-port.js';
import { loopbackHold } from '../agent-tool-reach/loopback-hold.js';
import { offeredAgentToolsReader } from '../agent-tool-reach/offered-agent-tools-reader.js';
import type { ServerPrincipalProof } from '../../services/core/connections-lease/index.js';
import { initAgentRaiseCards } from '../../services/core/approvals/agent-raise/agent-raise-cards.js';
import { wirePreparedStarts } from './capability-wiring/prepared-starts.js';
import { registerNotifyUserHold } from './capability-wiring/notify-user-hold.js';
import { mcpCapabilityDepsOf } from './capability-wiring/mcp-capability-deps.js';
import { wireApprovalSubjectNames } from './capability-wiring/approval-subject-names.js';
import { routeDoorDeps } from './capability-wiring/route-door-deps.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { composeDorkOsCapabilityRegistry } from '../../services/core/self-description/dorkos-registry.js';
import { logger } from '../../lib/logger.js';
import { auditCapabilityDeps } from '../../services/record/audit/index.js';
import { createDorkLinkLookups } from '../../services/core/links/link-lookups.js';
import { callerViewer } from '../../services/rooms/service/room-caller-author.js';
import { listRoomsAcrossCommunities } from '../../services/communities/index.js';
import { sessionExists } from '../../services/session/launch/session-exists.js';
import { kitDepsFor } from './capability-wiring/kit-wiring.js';
import * as heartbeats from '../../services/heartbeats/index.js';
import {
  createCapabilityAttributionObserver,
  createCapabilityGateAuditObserver,
} from '../../services/core/agent-identity/index.js';
import { wireCapabilitiesChangedBroadcast } from '../../services/core/streams/screen/live-change-broadcasts.js';
import { eventFanOut } from '../../services/core/event-fan-out.js';
import { bindReadOnlyMcpToolRegistry } from '../../services/core/external-mcp/tool-security.js';
import { movedToolTierOf } from '../../services/core/capabilities/declarations/gate-action.js';
import { bindMovedToolTiers } from '../../services/runtimes/claude-code/messaging/classifier-context.js';
import { bindDorkosToolNames } from '../../services/record/audit/record-tool-use.js';
import { initCapabilityTierGate } from '../../services/core/capabilities/index.js';
import { onTrustStopChange } from '../../services/core/operator/config-write.js';
import { onAgentChatsRunning } from '../../services/core/operator/agent-chats/max-agent-chats.js';
import { agentLaunchSlotsInUse } from '../../services/session/launch/launch-cap.js';
import {
  recordPermissionChange,
  agentRequestWriter,
  personWriter,
} from '../../services/core/permissions/index.js';
import {
  startConnectorRuntimeMcpListener,
  agentRuntimeCallerFacts,
} from '../../services/runtimes/connector-mcp/index.js';
import { agentScopedPrincipals } from '../agent-tool-reach/agent-scoped-principals.js';
import { nativeToolTurns } from '../agent-tool-reach/native-tool-turns.js';
import { createConnectorRuntimeMcpServer } from '../../services/connectors/execution/runtime-mcp-server.js';
import { wireAllowanceGate } from './capability-wiring/allowance-gate.js';
import { recordLinearQuery } from './capability-wiring/linear-query-audit.js';
import { resolveToolVisibilityFor } from '../../services/runtimes/shared/permission-tool-filter.js';
import {
  connectorRuntimeConsumer,
  connectorRuntimeHeaders,
} from '../../services/runtimes/connector-tools.js';
import { connectorThreadKeys } from '../../services/connectors/principal/thread-keys.js';
import { getExtensionConnectionServices } from '../../services/connectors/extensions/extension-connections-seam.js';
import { isConnectorRuntimeCapabilityId } from '../../services/connectors/runtime-capability-scope.js';
import { operationsListNote } from '../../services/connectors/access/level-gap-lines.js';
import { env } from '../../env.js';
import { chatTurnCapabilityDeps } from './work-graph.js';
import { createDocFrameSdkProbe } from '../../services/runtimes/test-mode/doc-frame/doc-frame-sdk-probe.js';
import { configureDocFrameSdkProbe } from '../../services/runtimes/test-mode/doc-frame/doc-frame-sdk-scenario.js';
import type {
  ConnectorRuntimeRequestProbe,
  ConnectorRuntimeExecutionProbe,
} from '../../routes/test-control.js';
import { ConnectorEventAccessQueryService } from '../../services/connectors/events/access-query-service.js';
import type { WireConnectorEventsAndApprovalsResult } from './connector-events-approvals.js';
import type { MountCoreRoutesResult } from './core-routes.js';
import type { WireCoreStoresResult } from './core-stores.js';
import type { WireConnectorServicesResult } from './connector-services.js';
import type { OpenConfigAndDatabaseResult } from './config-and-database.js';
import type { WireDocDeliveryResult } from './doc-delivery.js';
import type { WireRoomsResult } from './rooms.js';
import type { WireSessionServicesResult } from './session-services.js';
import type { WireMcpTasksAndSkillsResult } from './mcp-tasks-skills.js';
import type { ServerRefs } from '../server-refs.js';
import { globalMcpPersonDepsFor } from '../../services/mesh/global-mcp/global-mcp-person-capabilities.js';
import { telemetryDestinationDepsFor } from './capability-wiring/telemetry-destination-deps.js';
import { publishingDepsFor } from './capability-wiring/publishing-deps.js';
import type { StartTelemetryExtensionsAndRuntimesResult } from './telemetry-extensions-runtimes.js';
import { wirePrograms } from '../programs.js';
import {
  connectionOwnerDepsFor,
  type ConnectionOwnerServices,
} from '../../services/connectors/resources/owner-capabilities.js';
import { enrichTopology } from '../../routes/mesh-topology.js';
import { sessionRelayDoorDeps } from '../../routes/session-relay.js';
import { captureClientError } from '../../services/telemetry/reporters/error-reporter.js';
import { feedbackHistoryDeps } from '../../services/telemetry/reporters/feedback-history-capability.js';
import { probeLoopbackPort } from '../../services/workbench-serve/index.js';
import { isPersonalComputer } from '../../services/core/server-role/role-checks.js';
import { experimentOn } from '../../services/core/config/describe-experiments.js';
import { readStateDoorDeps } from '../../routes/read-cursors.js';
import { writeDefaultAgent } from '../../routes/config.js';
import { managedCloudRefusalCode } from '../../routes/managed-cloud-error.js';
import { extensionPersonDoorDeps } from '../../routes/extensions-approval.js';
import { relaySetupReadDepsFrom } from '../../services/relay/setup-reads/relay-setup-read-capabilities.js';
import {
  projectComputerPlacement,
  projectComputerPlacementById,
} from '../../routes/computer-placement.js';
import { agentPersonaDeps } from './agent-persona-deps.js';
import { savePersonFile } from '../../services/canvas/doc-channel/writes/person-file-save.js';
import { seedHeartbeatFile } from '../../services/heartbeats/heartbeat-file.js';
import { memoryTidyDepsFor } from './capability-wiring/memory-tidy-wiring.js';
import { localBrowserDoorDepsOf } from '../../services/core/runtime-doors/local-browser-doors.js';

/** What {@link composeCapabilities} reads from the startup steps before it. */
export interface ComposeCapabilitiesInput extends ConnectionOwnerServices {
  localBrowserService: WireMcpTasksAndSkillsResult['localBrowserService'];
  docChannelHttp: WireConnectorEventsAndApprovalsResult['docChannelHttp'];
  permissionService: MountCoreRoutesResult['permissionService'];
  connectorRegistry: WireCoreStoresResult['connectorRegistry'];
  connectorOperatorQueries: WireConnectorServicesResult['connectorOperatorQueries'];
  connectorAuthorization: WireConnectorServicesResult['connectorAuthorization'];
  linearQueryAuthorization: WireConnectorServicesResult['linearQueryAuthorization'];
  connectorBroker: WireDocDeliveryResult['connectorBroker'];
  connectorAccess: WireDocDeliveryResult['connectorAccess'];
  connectorHolds: WireDocDeliveryResult['connectorHolds'];
  roomService: WireRoomsResult['roomService'];
  roomMerges: WireRoomsResult['roomMerges'];
  roomRepos: WireRoomsResult['roomRepos'];
  auditLog: WireCoreStoresResult['auditLog'];
  auditAccounts: WireCoreStoresResult['auditAccounts'];
  agentPauses: WireCoreStoresResult['agentPauses'];
  chatMessaging: WireSessionServicesResult['chatMessaging'];
  todoPromises: WireSessionServicesResult['todoPromises'];
  workQueue: WireSessionServicesResult['workQueue'];
  workClaims: WireSessionServicesResult['workClaims'];
  programClaims: WireSessionServicesResult['programClaims'];
  telemetryDestinations: StartTelemetryExtensionsAndRuntimesResult['telemetryDestinations'];
  activityService: WireCoreStoresResult['activityService'];
  roomStore: WireRoomsResult['roomStore'];
  approvalService: WireConnectorEventsAndApprovalsResult['approvalService'];
  connectorRuntimePrincipals: WireConnectorServicesResult['connectorRuntimePrincipals'];
  connectorOwner: WireCoreStoresResult['connectorOwner'];
  deps: WireMcpTasksAndSkillsResult['deps'];
  connectorRoutes: MountCoreRoutesResult['connectorRoutes'];
  connectionAccessDeps: MountCoreRoutesResult['connectionAccessDeps'];
  connectorProgramPrincipals: WireConnectorServicesResult['connectorProgramPrincipals'];
  connectorEventSubscriptions: WireConnectorEventsAndApprovalsResult['connectorEventSubscriptions'];
  connectorOwnsAgent: WireConnectorServicesResult['connectorOwnsAgent'];
  connectorAccessNarrowing: WireConnectorServicesResult['connectorAccessNarrowing'];
  connectorAccessApproval: WireConnectorServicesResult['connectorAccessApproval'];
  db: OpenConfigAndDatabaseResult['db'];
  managedEventConsent: WireConnectorServicesResult['managedEventConsent'];
  connectorOwnerBoundary: MountCoreRoutesResult['connectorOwnerBoundary'];
}

/**
 * Compose the capability registry and wire everything that reads it.
 *
 * @param refs - The server's live references, which shutdown reads.
 * @param built - What the steps before this one built.
 */
export async function composeCapabilities(refs: ServerRefs, built: ComposeCapabilitiesInput) {
  const {
    localBrowserService,
    docChannelHttp,
    permissionService,
    connectorRegistry,
    connectorOperatorQueries,
    connectorAuthorization,
    linearQueryAuthorization,
    connectorBroker,
    connectorAccess,
    connectorHolds,
    roomService,
    roomMerges,
    roomRepos,
    auditLog,
    auditAccounts,
    agentPauses,
    chatMessaging,
    todoPromises,
    workQueue,
    workClaims,
    programClaims,
    telemetryDestinations,
    activityService,
    roomStore,
    approvalService,
    connectorRuntimePrincipals,
    connectorOwner,
    deps,
    connectorRoutes,
    connectorProgramPrincipals,
    connectorEventSubscriptions,
    connectorOwnsAgent,
    connectorAccessNarrowing,
    connectorAccessApproval,
    db,
    managedEventConsent,
    connectorOwnerBoundary,
  } = built;
  // ── Capability Registry (spec `capability-registry`) ─────────────────────
  // Compose the single registry now that its dependency bags are settled:
  // `mcpToolDeps` (operator handles) and `marketplaceMcpDeps` (marketplace
  // bundle) have their final values, so every capability whose domain is
  // enabled is present. Composing all domains together is what gives cross-domain
  // duplicate detection, and `composeDorkOsCapabilityRegistry` asserts each
  // enabled domain's deps at this point — a wiring bug fails the boot, not the
  // first request. Both MCP servers (via the closures above) and the catalog
  // route below share this one instance.
  // The attribution observer records an Activity event for every invocation
  // made by an agent that presented an identity token (spec `agent-trust`
  // §3.1). Unattributed calls write nothing, so the no-token path is unchanged.
  //
  const mcpDeps = mcpCapabilityDepsOf(refs);
  // Every gate asks an agent's allowance through the tool's own preflight (DOR-5645).
  const allowanceReads = wireAllowanceGate(connectorAuthorization, connectorBroker, db);
  registerNotifyUserHold(() => refs.mcpToolDeps);
  refs.capabilityRegistry = composeDorkOsCapabilityRegistry(
    {
      logger,
      docChannelDownstream: docChannelHttp.downstream,
      docChannelGrantDeps: {
        service: docChannelHttp.grants,
        authorization: docChannelHttp.authorization,
      },
      // The file browser's saves share the installation's one file gate (DOR-4978).
      fileDeps: { save: (input, owner) => savePersonFile(docChannelHttp.fileWrites, input, owner) },
      // An agent's approved `change_permission` writes as Settings does (`agent-permissions` D9).
      permissionService,
      // A permission request finds no capability behind an experiment that is off (DOR-4978).
      experimentOn,
      // The Activity feed is on every server, whatever runtimes started.
      activityDeps: { activityService },
      // The Inbox's history, on `/api/notifications` wherever it was mounted by hand (DOR-4978).
      ...(deps.notifications && { notificationReadDeps: { service: deps.notifications } }),
      // The app's crash reports and the dev-server port check, on every server (DOR-4978).
      clientErrorDeps: { capture: captureClientError },
      portCheckDeps: { probe: probeLoopbackPort, personalComputer: isPersonalComputer },
      // This install's own feedback reports, read from the site, on every server (DOR-4978).
      feedbackHistoryDeps,
      // A person's read cursors, on `/api/read-cursors` (DOR-4978): the stores the hand
      // route reached, read at call time.
      readStateDoorDeps,
      // `templates.list` reads the data directory the template routes write.
      ...(deps.templates && { templateDeps: { dorkHome: deps.templates.dorkHome } }),
      // The default agent's writer, on `/api/config/agents/defaultAgent` on every server (DOR-4978).
      defaultAgentDeps: { write: writeDefaultAgent },
      ...(refs.mcpToolDeps && { operatorDeps: refs.mcpToolDeps }),
      preparedStarts: wirePreparedStarts(refs, db),
      ...(connectorRuntimePrincipals && nativeToolTurns(connectorRuntimePrincipals, refs)),
      ...(refs.marketplaceMcpDeps && { marketplaceDeps: refs.marketplaceMcpDeps }),
      // Ordinary MCP surfaces expose only provider-neutral discovery. Private
      // account management stays in owner routes, while exact operation calls
      // use the authenticated internal connector listener below.
      connectorDeps: {
        registry: connectorRegistry,
        catalog: (input) =>
          connectorOperatorQueries.catalog({
            ...input,
            includeAuthenticationSetup: false,
          }),
        ...(refs.adapterManager && { relay: refs.adapterManager }),
      },
      localBrowserDeps: localBrowserService,
      // The Agent browser's human controls on the mount (DOR-4978), where its hand routes ran.
      ...localBrowserDoorDepsOf(localBrowserService, deps.localBrowserProfiles),
      connectorExecutionDeps: {
        authorization: connectorAuthorization,
        broker: connectorBroker,
        // The shell's checked Linear query (DOR-5645).
        linearQuery: { authorization: linearQueryAuthorization, audit: recordLinearQuery },
        access: connectorAccess,
        ...(refs.connectorAgentRequests && { requests: refs.connectorAgentRequests }),
        holds: connectorHolds,
        operationsNote: (agentId, connectionId, toolkit) =>
          operationsListNote(db, agentId, connectionId, toolkit),
        allowance: allowanceReads, // what a write's or archive's preflight reads it through
      },
      // Agents changing connection access (spec `agent-grant-autonomy` phases 2-3).
      accessChangeDeps: {
        narrowing: connectorAccessNarrowing,
        approval: connectorAccessApproval,
        db,
      },
      // The MCP-server-management domain — its deps are built above so the
      // `mcp.import` fallback closure narrows `meshCore`.
      ...(mcpDeps && { mcpDeps }),
      // The MCP servers a person adds for every agent, on their REST paths (DOR-4978).
      ...globalMcpPersonDepsFor(deps, () => refs.meshCore),
      // Where usage data goes, on `/api/telemetry-destinations` (DOR-5000).
      ...telemetryDestinationDepsFor(telemetryDestinations),
      ...publishingDepsFor(() => refs.meshCore, roomStore), // published pages (publish-and-share §8)
      // The owner's programs (DOR-5313); building them sweeps and says the carried-over notice.
      // A revoke ends the program's claims at once (DOR-5463). The same hook, through the real
      // `program.revoke` and `wirePrograms`: `conversations/claims/__tests__/program-claim-doors.test.ts`.
      ...wirePrograms(db, { onRevoked: (keyId) => programClaims.service.endForKey(keyId) }),
      // The owner's doors (DOR-4978) on the hand routes' services; teams read as allowances do.
      connectionOwnerDeps: connectionOwnerDepsFor(
        built,
        refs.connectorAgentRequests,
        managedCloudRefusalCode,
        { authorization: connectorAuthorization, broker: connectorBroker, db }
      ),
      // The owner's access doors and the app keys, on the hand routes' instances (DOR-4978).
      connectionAccessDeps: built.connectionAccessDeps,
      providerKeyDeps: connectorRoutes.providers,
      ...extensionPersonDoorDeps(refs.extensionManager, activityService), // DOR-4978
      sessionRelayDeps: sessionRelayDoorDeps(), // chat from the web's doors (DOR-4978)
      ...relaySetupReadDepsFrom(deps.relay), // the chat-connection setup reads (DOR-4978)
      // Terminal close, agent-file status, Shapes and the claim feed (DOR-4978).
      ...routeDoorDeps(deps),
      // The rooms domain (room-participation spec §10.2, §10.3): the verbs an
      // agent has in the rooms it belongs to. The SAME service instances the
      // REST routes and the trigger dispatcher hold — one set of membership
      // rules, one cascade guard, one budget, one merge queue, whichever surface
      // reaches them.
      roomDeps: { rooms: roomService, merges: roomMerges, repos: roomRepos },
      // `GET /api/rooms` on the mount: this computer's rooms and every other community's half.
      roomListDeps: {
        list: (viewer, query) =>
          listRoomsAcrossCommunities({ service: roomService, viewer, query }),
      },
      // How a saved note learns which room it was written in (DOR-632), derived for the
      // CALLING session so a model cannot name its own provenance.
      memoryDeps: { roomLabelForSession: (id: string) => roomService.roomLabelForSession(id) },
      ...memoryTidyDepsFor(() => refs.meshCore), // the memory tidy and its doors (DOR-4308)
      // `audit.verify`: anyone may check the audit log's chain (spec `audit-trail`).
      auditDeps: {
        ...auditCapabilityDeps(auditLog, auditAccounts, runtimeRegistry),
        // `running_chats` lists every agent, zero included, whatever runtimes started.
        roster: () => refs.meshCore,
      },
      // `agent.pause` / `agent.resume`: anyone may stop any agent (spec `audit-trail` PR5).
      agentPauseDeps: { pauses: agentPauses },
      agentHomeDeps: agentPersonaDeps, // a persona move finds its agent (DOR-4978)
      // `approvals.withdraw`: an agent takes back its own waiting request (DOR-4586).
      approvalWithdrawDeps: { db },
      // `link.resolve`: what a `/r/<dork-uri>` link opens, for the caller (DOR-5046).
      linkDeps: {
        lookups: createDorkLinkLookups({
          db,
          rooms: roomService,
          roomCaller: (context) => callerViewer(roomService, context, 'read'),
          accounts: auditAccounts,
          chatExists: (sessionId) => sessionExists(sessionId),
          agents: { get: (agentId) => refs.meshCore?.get(agentId) },
        }),
      },
      // Chats messaging chats (spec `spin-off-chats`).
      chatMessageDeps: chatMessaging,
      // What agents promised (spec `heartbeats` §12): an agent records its
      // own, and anyone reads every agent's list.
      todoPromiseDeps: todoPromises.capabilityDeps,
      // To-dos (DOR-3088): the agents' to-do tools.
      todoDeps: todoPromises.todoCapabilityDeps,
      // The app's to-do and promise doors, reads and a person's writes (DOR-4978).
      ...todoPromises.httpCapabilityDeps,
      workQueueDeps: workQueue.capabilityDeps,
      // A person's queue doors, served on the REST paths (DOR-4978).
      workQueuePersonDeps: workQueue.personDeps,
      // The agent registry's doors on `/api/mesh/*` (DOR-4978): the same services
      // the hand routes held, topology counts included.
      ...(refs.meshCore && {
        meshDeps: {
          meshCore: refs.meshCore,
          taskStore: refs.taskStore,
          relayCore: refs.relayCore,
          activity: activityService,
          views: {
            enrichTopology,
            projectPlacement: projectComputerPlacement,
            projectPlacementById: projectComputerPlacementById,
          },
          seedHeartbeatFile,
        },
      }),
      workClaimDeps: workClaims.capabilityDeps,
      // A program's claims on work, behind the program bar (DOR-5463).
      programClaimDeps: programClaims.capabilityDeps,
      ...chatTurnCapabilityDeps(() => refs.meshCore),
      ...kitDepsFor(() => refs.meshCore), // the computer tools kit, in process (§5.9)
    },
    // A beat's direct room posts and chat sends are counted (spec `heartbeats` §8).
    heartbeats.withBeatBypassCount(createCapabilityAttributionObserver(activityService))
  );
  // A running extension's tools join and leave the registry (DOR-2685); every
  // open window re-fetches the catalog and the permissions page when they do.
  wireCapabilitiesChangedBroadcast(refs.capabilityRegistry, eventFanOut);
  // From here (C9b): the login-off carve-out reads each capability's own flag, Auto mode's notes
  // read a moved tool's own tier, and Doe's DorkOS tools are the names capabilities list.
  const composed = refs.capabilityRegistry;
  bindReadOnlyMcpToolRegistry(composed);
  bindMovedToolTiers((name) => movedToolTierOf(composed, name));
  bindDorkosToolNames(composed);
  // Extensions started at boot, before the registry existed: hand every
  // running one's tools over now, and every later start hands its own over
  // as it starts. An uninstall clears the removed extension's per-tool
  // permission settings through the one permission writer (DOR-2685).
  refs.extensionManager?.attachAgentTools({
    registry: refs.capabilityRegistry,
    forgetToolPermissions: (extensionId, extensionName, opts) => {
      // A removed extension reads nothing more: every connection approval and
      // grant it held is revoked with it (DOR-3547, Security M8/N3).
      getExtensionConnectionServices()?.approvals.revoke(extensionId);
      return permissionService.forgetExtensionActions(extensionId, extensionName, opts);
    },
  });
  // The approval card names what it acts on (DOR-1929): `capability-wiring/approval-subject-names.ts`.
  wireApprovalSubjectNames(refs, roomStore, db);
  // Arm tier enforcement (spec `agent-trust` §3.2) now that both the approval
  // primitive and the Activity feed exist. The gate runs INSIDE `registry.invoke`
  // (DOR-467), so every surface that reaches a capability through the registry is
  // gated by construction rather than by remembering to be; the legacy marketplace
  // routes, which own their own effect, reach the same gate through
  // `authorizeCapability`. Until this call the gate REFUSES destructive
  // invocations rather than allowing them, so a wiring mistake here fails loudly
  // instead of silently opening the gate.
  initCapabilityTierGate({
    approvals: approvalService,
    onAttempt: createCapabilityGateAuditObserver(activityService),
  });
  // An agent's front-door raise goes on a card in the same store (DOR-4355 M4).
  initAgentRaiseCards(approvalService);
  // Wire the permission half of the same gate (spec `agent-permissions` D6):
  // the live `permissions` config section, read per call like everything else
  // this gate decides on. The agent's own overrides are read fresh off its
  // manifest file by the default source.
  // A Files & commands stop moved through a general config door (the Runtimes
  // settings, `PATCH /api/config`, or a config patch a person approved) is a
  // permission change like any other, so it lands in the permission history
  // (spec `agent-permissions` D10). The preset writes its stop itself and
  // records it with the preset, so it does not come through here.
  onTrustStopChange((moves, write) => {
    void recordPermissionChange(activityService, {
      changes: moves.map((move) => ({
        target: { kind: 'default' },
        key: { kind: 'files', ...(move.runtime ? { runtime: move.runtime } : {}) },
        before: move.before,
        after: move.after,
      })),
      surface: write.writer.kind === 'agent' ? 'agent-request' : 'api',
      // A general config door cannot say who is behind it; an agent's patch
      // reached a trust stop only because a person approved it on a card.
      writer:
        write.writer.kind === 'agent'
          ? agentRequestWriter({ name: write.writer.agentName ?? 'An agent' })
          : personWriter('local-trust'),
    });
  });
  // How many agent chats run now, for the agent-chats-at-once card and its log
  // line (DOR-3441 follow-up), handed in so the rule reaches no other domain.
  onAgentChatsRunning(agentLaunchSlotsInUse);
  configureDocFrameSdkProbe(undefined);
  if (connectorRuntimePrincipals) {
    const scopedPrincipals = agentScopedPrincipals(connectorRuntimePrincipals);
    const loopbackToolHold = loopbackHold(scopedPrincipals, approvalService, (p) =>
      connectorRuntimePrincipals.isPrincipalCurrent(p)
    );
    const agentServerFactory = async (principal: ServerPrincipalProof) => {
      const identity = await scopedPrincipals.identityFor(principal);
      if (!identity) return null;
      // What a Blocked permission hides from this agent (spec
      // `agent-permissions` D15), read fresh for this turn.
      // And what its level refuses (member-checks §7.4), for the facts its calls carry.
      const visibility = await resolveToolVisibilityFor(
        identity.agentPath,
        { inactive: Boolean(identity.inactive) },
        agentRuntimeCallerFacts(principal, identity)
      );
      // Converted tools stay off this listener until their C12 step (C9a, C9b),
      // and a runtime that cannot summarize on request is not offered the tool
      // that asks it to (DOR-2732).
      const runtimeHidden = runtimeHiddenToolNames(
        principal.claims,
        runtimeRegistry.listRuntimes()
      );
      const hidden = new Set([...visibility.hiddenToolNames, ...runtimeHidden]);
      const wiring = { db, registry: refs.capabilityRegistry!, hold: loopbackToolHold };
      return agentToolsServer(wiring, principal, identity, hidden, runtimeHidden);
    };
    refs.connectorRuntimeMcpListener = await startConnectorRuntimeMcpListener({
      principals: scopedPrincipals,
      // Only the test runtime's server-run probes speak as Claude Code here.
      acceptInProcessRuntime: Boolean(env.DORKOS_TEST_RUNTIME),
      // A thread key's thread fetched its DorkOS tools (DOR-4384).
      onAgentToolsListed: (bearer) => connectorThreadKeys.noteToolsListed(bearer),
      serverFactory: (principal) =>
        createConnectorRuntimeMcpServer(refs.capabilityRegistry!, principal),
      agentServerFactory,
    });
    const readOfferedAgentTools = offeredAgentToolsReader(scopedPrincipals, agentServerFactory);
    for (const runtime of runtimeRegistry.listRuntimes()) {
      connectorRuntimeConsumer(runtime)?.setConnectorRuntimeTools({
        principals: scopedPrincipals,
        threadKeys: connectorThreadKeys,
        listenerUrl: refs.connectorRuntimeMcpListener.url,
        agentToolsUrl: refs.connectorRuntimeMcpListener.agentUrl,
        readOfferedAgentTools,
        isConnectorCapabilityId: isConnectorRuntimeCapabilityId,
        accessSnapshot: (agentId, sessionId) =>
          connectorAccess.accessSnapshot(connectorOwner, agentId, sessionId),
      });
    }
    if (env.DORKOS_TEST_RUNTIME) {
      // Same original boot service and managed-turn lifecycle as the connector probes below.
      // Fixed log-only Doc workflow: no model call, arbitrary tool dispatch or extra authority policy.
      configureDocFrameSdkProbe(
        createDocFrameSdkProbe({
          enabled: true,
          tools: {
            principals: scopedPrincipals,
            listenerUrl: refs.connectorRuntimeMcpListener.url,
            agentToolsUrl: refs.connectorRuntimeMcpListener.agentUrl,
            isConnectorCapabilityId: isConnectorRuntimeCapabilityId,
          },
          channels: docChannelHttp.channels,
          bindProbeSession: async (sessionId, agentPath) => {
            await runtimeRegistry.persistSessionRuntime(
              sessionId,
              'claude-code',
              { kind: 'test-harness' },
              agentPath
            );
          },
        })
      );
      const callRuntimeConnectorTool = async (input: {
        readonly sessionId: string;
        readonly agentPath: string;
        readonly signal: AbortSignal;
        readonly name: 'connectors.request_connection' | 'connectors.execute_read';
        readonly arguments: Record<string, unknown>;
      }) => {
        await runtimeRegistry.persistSessionRuntime(
          input.sessionId,
          'claude-code',
          { kind: 'test-harness' },
          input.agentPath
        );
        let ownsBinding = true;
        const binding = await connectorRuntimePrincipals.openTurn(
          {
            runtime: 'claude-code',
            canonicalSessionId: input.sessionId,
            agentPath: input.agentPath,
            canonicalCwd: input.agentPath,
            signal: input.signal,
          },
          { isCurrent: () => ownsBinding && !input.signal.aborted }
        );
        const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
          import('@modelcontextprotocol/sdk/client/index.js'),
          import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
        ]);
        const client = new Client(
          { name: 'dorkos-e2e-connector-request', version: '1.0.0' },
          { capabilities: {} }
        );
        try {
          await client.connect(
            new StreamableHTTPClientTransport(new URL(refs.connectorRuntimeMcpListener!.url), {
              requestInit: {
                headers: connectorRuntimeHeaders({
                  bearer: binding.bearer,
                  runtime: 'claude-code',
                  canonicalCwd: input.agentPath,
                }),
              },
            })
          );
          return await client.callTool(
            {
              name: input.name,
              arguments: input.arguments,
            },
            undefined,
            { signal: input.signal, timeout: 120_000 }
          );
        } finally {
          ownsBinding = false;
          await client.close().catch(() => {});
          await connectorRuntimePrincipals.revoke(binding.bindingId, 'turn_terminal');
        }
      };
      const runtimeRequestProbe: ConnectorRuntimeRequestProbe = (input) =>
        callRuntimeConnectorTool({
          ...input,
          name: 'connectors.request_connection',
          arguments: { ...input.request },
        });
      const runtimeExecutionProbe: ConnectorRuntimeExecutionProbe = (input) =>
        callRuntimeConnectorTool({
          ...input,
          name: 'connectors.execute_read',
          arguments: { ...input.target },
        });
      if (deps.testControl) {
        deps.testControl.connectorRequestProbe = () => runtimeRequestProbe;
        deps.testControl.connectorExecutionProbe = () => runtimeExecutionProbe;
      }
    }
    logger.info('[Connectors] Runtime execution listener initialized');
  }
  connectorRoutes.execution = {
    connectorRegistry,
    capabilities: refs.capabilityRegistry,
    authorization: connectorAuthorization,
    access: connectorAccess,
    programPrincipals: connectorProgramPrincipals,
    eventAccess: new ConnectorEventAccessQueryService(
      connectorEventSubscriptions,
      { ownsAgent: connectorOwnsAgent },
      connectorProgramPrincipals,
      managedEventConsent
    ),
    ...connectorOwnerBoundary,
  };
  // GET /api/capabilities/catalog — the self-description catalog. (The bare
  // `/api/capabilities` path already serves the per-runtime capability matrix, a
  // different, client-facing contract; the registry catalog lives one segment
  // deeper.) Declared as the `capabilities.list` capability's `http` surface so it
  // projects into OpenAPI (task 2.5).
  //
  // POST /api/capabilities/:id/invoke — the generic capability dispatch endpoint
  // (task 2.4). Dispatches through the same composed registry, so every
  // capability is reachable by id; it rides the `/api` chain's session gate,
  // giving it the standard `/api/*` auth posture — not the tokenless `/mcp`
  // read-only carve-out — so mutating capabilities are never reachable
  // tokenlessly. Both are served from the Hono `/api` app (`http/hono-api.ts`).
  deps.capabilities = refs.capabilityRegistry;
  logger.info(
    `[Capabilities] Registry composed (${refs.capabilityRegistry.capabilities.length} capabilities); catalog at GET /api/capabilities/catalog, invoke at POST /api/capabilities/:id/invoke`
  );

  // Inject relay into every registered runtime (a no-op for all runtimes today;
  // the method survives on the interface for future relay-aware runtimes).
  // Registry-wide rather than default-only: a relay-aware runtime needs the
  // relay whether or not it happens to be `runtimes.default`.
  if (refs.relayCore) {
    for (const runtime of runtimeRegistry.listRuntimes()) runtime.setRelay?.(refs.relayCore);
  }
}
