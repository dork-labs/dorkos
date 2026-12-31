import { HandoffTerminalSource } from '../../services/rooms/handoff/handoff-terminal-source.js';
import { OwnerAccountUnreadableError } from '../../services/core/auth/index.js';
import { ownerRoomViewerOrWait } from '../../services/rooms/service/owner-room-viewer-or-wait.js';
import type { RoomService } from '../../services/rooms/room-service.js';
import { HandoffOutboxStore } from '../../services/rooms/handoff/outbox/handoff-outbox-store.js';
/**
 * The connector services built on the registered providers: sign-in refresh,
 * lifecycle, management, reconciliation, usage, managed mirrors, event
 * subscriptions and grants, operator queries and principals.
 *
 * Moved out of `index.ts` unchanged; it runs at the same point in `start()`.
 *
 * @module startup/steps/connector-services
 */
import { SignInRefresher } from '../../services/connectors/resources/sign-in-refresh.js';
import { createConnectorAccess } from '../../services/connectors/access/connector-access.js';
import { AccessNarrowingService } from '../../services/connectors/access/access-narrowing.js';
import { AccessApprovalService } from '../../services/connectors/access/access-approval.js';
import { createApprovalRequests } from '../../services/connectors/access/approval-requests.js';
import { createAccessChangeEvents } from '../../services/connectors/access/access-change-events.js';
import { setQuietSyncChecks } from '../../services/connectors/access/team-writes/team-write-run.js';
import { configManager } from '../../services/core/config-manager.js';
import { ConnectorAuthenticationFlowService } from '../../services/connectors/resources/authentication-flow-service.js';
import { logger } from '../../lib/logger.js';
import { ConnectorLifecycleService } from '../../services/connectors/resources/lifecycle-service.js';
import { ConnectorManagementActionService } from '../../services/connectors/management-action-service.js';
import { ConnectorManagementReviewService } from '../../services/connectors/management-review-service.js';
import { applyTrustedStoresAtBoot } from '../../services/mesh/seed-open-mesh.js';
import { ConnectorUsageStore } from '../../services/connectors/execution/usage-store.js';
import { ExtensionConnectionApprovalStore } from '../../services/connectors/extensions/extension-connection-approvals.js';
import { ExtensionConnectionReader } from '../../services/connectors/extensions/extension-connection-reader.js';
import { setExtensionConnectionServices } from '../../services/connectors/extensions/extension-connections-seam.js';
import { ManagedUsageMirrorService } from '../../services/connectors/execution/managed-usage-mirror-service.js';
import { getCloudLinkManager } from '../../services/core/auth/cloud-link.js';
import { ManagedConnectorCloudError } from '../../services/core/auth/cloud-link-client.js';
import type { ConnectorOwnerAuthority } from '../../services/core/connections-lease/index.js';
import { ConnectorSubscriptionService } from '../../services/connectors/events/subscription-service.js';
import { ConnectorEventGrantService } from '../../services/connectors/events/grant-service.js';
import { wireAppEventRoutes } from './capability-wiring/connector-event-mini-apps.js';
import { ConnectorEventSessionSourceAdapter } from '../../services/connectors/events/session-source-adapter.js';
import { CanonicalConnectorEventSessionTarget } from '../../services/connectors/events/session-target.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { ManagedConnectorEventPullService } from '../../services/connectors/events/managed-pull-service.js';
import { ConnectorAppActionsService } from '../../services/connectors/resources/app-actions-service.js';
import { CatalogLogoService } from '../../services/connectors/resources/catalog-logos.js';
import { ConnectorOperatorQueryService } from '../../services/connectors/resources/operator-query-service.js';
import { ConnectorExecutionAuthorizationService } from '../../services/connectors/execution/authorization-service.js';
import { LinearQueryAuthorization } from '../../services/connectors/execution/linear-query/linear-query-authorization.js';
import { ConnectorProgramPrincipalService } from '../../services/connectors/principal/program-principal-service.js';
import { ConnectorRuntimePrincipalService } from '../../services/connectors/principal/runtime-principal-service.js';
import { CanonicalConnectorRuntimeAuthorityResolver } from '../../services/connectors/principal/runtime-authority-resolver.js';
import { connectorThreadKeys } from '../../services/connectors/principal/thread-keys.js';
import { CanonicalConnectorAgentRequestAuthority } from '../../services/connectors/agent-request-authority.js';
import { ConnectorAgentRequestSourceAdapter } from '../../services/connectors/agent-request-service.js';
import { DocBatchAdmission } from '../../services/canvas/doc-channel/delivery/batch-admission.js';
import { privateDocTurnBudget } from '../../services/canvas/doc-channel/delivery/final-budget.js';
import type { WireCoreStoresResult } from './core-stores.js';
import type { WireConnectorEventsAndApprovalsResult } from './connector-events-approvals.js';
import type { OpenConfigAndDatabaseResult } from './config-and-database.js';
import type { WireRoomsResult } from './rooms.js';
import type { ClaimDataDirectoryResult } from './data-directory.js';
import type { ServerRefs } from '../server-refs.js';

/**
 * What the connector-event room destination check answers while the owner account cannot be
 * read: "try again later", never "no" (member checks G8a; t1m and Security t2d). It throws the
 * typed failed read, so the event's own capped retry (`ConnectorEventDelivery`, before dispatch)
 * tries it again, and the event reaches no room meanwhile. The helper never keeps or re-runs it.
 * The one spot to change if this should answer "no": return `false` instead.
 */
function roomDestinationWhileOwnerUnreadable(): never {
  throw new OwnerAccountUnreadableError();
}

/**
 * Whether a connector event may go to a room: the room, as the owner sees it, is live and holds
 * the subscribing agent. While the owner account cannot be read it answers "try again later"
 * ({@link roomDestinationWhileOwnerUnreadable}), never "no".
 *
 * @param rooms - The room service.
 * @param roomId - The destination room.
 * @param agentPath - The subscribing agent's directory, when Mesh knows it.
 * @throws {OwnerAccountUnreadableError} While the owner account cannot be read.
 * @internal Exported for testing.
 */
export function authorizeRoomDestination(
  rooms: Pick<RoomService, 'authorRegistry' | 'getRoom' | 'listAgentMembers'>,
  roomId: string,
  agentPath: string | undefined
): boolean {
  const viewer =
    ownerRoomViewerOrWait(rooms.authorRegistry) ?? roomDestinationWhileOwnerUnreadable();
  const room = rooms.getRoom(roomId, viewer);
  return Boolean(
    room &&
    !room.archived &&
    agentPath &&
    rooms.listAgentMembers(roomId).some((member) => member.agentPath === agentPath)
  );
}

/** What {@link wireConnectorServices} reads from the startup steps before it. */
export interface WireConnectorServicesInput {
  connectorRegistry: WireCoreStoresResult['connectorRegistry'];
  connectorBootstrapper: WireConnectorEventsAndApprovalsResult['connectorBootstrapper'];
  db: OpenConfigAndDatabaseResult['db'];
  connectorBootEpoch: WireCoreStoresResult['connectorBootEpoch'];
  managedConnectorAuthority: WireConnectorEventsAndApprovalsResult['managedConnectorAuthority'];
  activityService: WireCoreStoresResult['activityService'];
  connectorAuthorityCleanup: WireCoreStoresResult['connectorAuthorityCleanup'];
  connectorOwner: WireCoreStoresResult['connectorOwner'];
  roomService: WireRoomsResult['roomService'];
  connectorEventSubscriptions: WireConnectorEventsAndApprovalsResult['connectorEventSubscriptions'];
  connectorEventSettings: WireConnectorEventsAndApprovalsResult['connectorEventSettings'];
  connectorEventIngress: WireConnectorEventsAndApprovalsResult['connectorEventIngress'];
  managedCloudProviderInstanceId: WireConnectorEventsAndApprovalsResult['managedCloudProviderInstanceId'];
  dorkHome: ClaimDataDirectoryResult['dorkHome'];
  docChannelRuntimePrincipals: WireRoomsResult['docChannelRuntimePrincipals'];
  docChannelHttp: WireConnectorEventsAndApprovalsResult['docChannelHttp'];
  canvasDocuments: WireRoomsResult['canvasDocuments'];
  messageQueueStore: WireCoreStoresResult['messageQueueStore'];
  arrivalRecord: { isHeld(agentId: string): boolean };
}

/**
 * Wire the connector services over the registered providers.
 *
 * @param refs - The server's live references, which shutdown reads.
 * @param built - What the steps before this one built.
 */
export async function wireConnectorServices(refs: ServerRefs, built: WireConnectorServicesInput) {
  const {
    connectorRegistry,
    connectorBootstrapper,
    db,
    connectorBootEpoch,
    managedConnectorAuthority,
    activityService,
    connectorAuthorityCleanup,
    connectorOwner,
    roomService,
    connectorEventSubscriptions,
    connectorEventSettings,
    connectorEventIngress,
    managedCloudProviderInstanceId,
    dorkHome,
    docChannelRuntimePrincipals,
    docChannelHttp,
    canvasDocuments,
    messageQueueStore,
  } = built;
  // Sign-ins can end at the service without DorkOS taking part: list each
  // way's accounts every 15 minutes (and when the owner opens Connections) so
  // an expired sign-in stops showing as working.
  const connectorSignIns = new SignInRefresher({
    registry: connectorRegistry,
    ways: connectorBootstrapper,
  });
  connectorSignIns.start();
  refs.stopConnectorFreshness = () => {
    connectorSignIns.stop();
    connectorBootstrapper.stop();
  };
  const grantAccess = createConnectorAccess({
    db,
    registry: connectorRegistry,
    bootEpoch: connectorBootEpoch,
    agents: () => refs.meshCore?.list() ?? [],
    managedAuthority: managedConnectorAuthority,
    activity: activityService,
    config: configManager,
    heldAgent: (agentId) => built.arrivalRecord.isHeld(agentId),
    agentRegistry: refs.meshCore,
  });
  const { reconciliation: connectorReconciliation, levels: connectorLevels } = grantAccess;
  const connectorAuthenticationFlows = new ConnectorAuthenticationFlowService({
    db,
    registry: connectorRegistry,
    sharing: grantAccess.sharing,
  });
  const interruptedConnectorStarts = connectorAuthenticationFlows.invalidateInterruptedStarts();
  if (interruptedConnectorStarts > 0) {
    logger.warn('[Connectors] Invalidated interrupted authentication starts', {
      count: interruptedConnectorStarts,
    });
  }
  const connectorLifecycle = new ConnectorLifecycleService({
    db,
    registry: connectorRegistry,
    authenticationFlows: connectorAuthenticationFlows,
    authorityCleanup: connectorAuthorityCleanup,
    managed: managedConnectorAuthority,
  });
  const connectorManagementActions = new ConnectorManagementActionService({
    db,
    registry: connectorRegistry,
    authorityCleanup: connectorAuthorityCleanup,
    lifecycle: connectorLifecycle,
    managedAuthority: managedConnectorAuthority,
  });
  const connectorManagementReviews = new ConnectorManagementReviewService({
    db,
    registry: connectorRegistry,
    authenticationFlows: connectorAuthenticationFlows,
    actions: connectorManagementActions,
    bootEpoch: connectorBootEpoch,
    resolveAgent: (_owner, agentId) => {
      if (!refs.meshCore?.getProjectPath(agentId)) return undefined;
      const agent = refs.meshCore.get(agentId);
      return agent ? { displayName: agent.displayName ?? agent.name } : undefined;
    },
  });
  // A level ("Read") follows its app's actions (ADR 260929-071355).
  connectorLevels.start();
  const stopSignInFreshness = refs.stopConnectorFreshness;
  refs.stopConnectorFreshness = () => {
    stopSignInFreshness?.();
    connectorLevels.stop();
    setQuietSyncChecks(undefined);
  };
  // The Trusted defaults that live outside config.json, once per install
  // (spec `trusted-by-default-flip` §5.3, §5.6): our agents may message each
  // other across projects, and an app nobody was given is shared with every
  // agent. A person who narrows either later keeps their choice.
  await applyTrustedStoresAtBoot(configManager, logger, {
    mesh: refs.meshCore,
    relayReady: refs.relayCore !== undefined,
    connections: grantAccess.sharing,
  });
  const connectorUsage = new ConnectorUsageStore(db);
  // Mini apps that read a connected app through DorkOS (DOR-3547).
  const extensionApprovals = new ExtensionConnectionApprovalStore(db);
  setExtensionConnectionServices({
    db,
    approvals: extensionApprovals,
    reader: new ExtensionConnectionReader(
      db,
      connectorRegistry,
      extensionApprovals,
      connectorUsage
    ),
  });
  const recoveredConnectorAttempts = connectorUsage.recoverPending(new Date().toISOString());
  if (recoveredConnectorAttempts > 0) {
    logger.warn('[Connectors] Recovered interrupted execution attempts', {
      count: recoveredConnectorAttempts,
    });
  }
  const managedUsageMirrors = new ManagedUsageMirrorService({
    db,
    cloud: getCloudLinkManager(),
    onRecoveryError: (attemptId, error) => {
      logger.warn('[Connectors] Managed receipt recovery deferred', {
        attemptId,
        error: error instanceof Error ? error.name : 'unknown_error',
        ...(error instanceof ManagedConnectorCloudError
          ? { code: error.code, status: error.status }
          : {}),
      });
    },
  });
  getCloudLinkManager().setManagedReceiptObserver((receipt) =>
    managedUsageMirrors.observe(receipt)
  );
  const connectorOwnsAgent = (owner: ConnectorOwnerAuthority, agentId: string): boolean =>
    owner.kind === connectorOwner.kind &&
    owner.kind === 'local_install' &&
    owner.installationId === connectorOwner.installationId &&
    refs.meshCore?.getProjectPath(agentId) !== undefined;
  // Agents changing connection access (spec `agent-grant-autonomy`): taking it
  // away (phase 2), and approving another agent's read request (phase 3).
  const accessChangeEvents = createAccessChangeEvents({
    activity: activityService,
    agentName: (agentId) => {
      const agent = refs.meshCore?.list().find((candidate) => candidate.id === agentId);
      return agent ? (agent.displayName ?? agent.name) : agentId;
    },
  });
  const connectorAccessNarrowing = new AccessNarrowingService({
    db,
    ownsAgent: connectorOwnsAgent,
    ...(managedConnectorAuthority && { managedAuthority: managedConnectorAuthority }),
    events: accessChangeEvents,
  });
  // The request service is built in a later step; the approval reaches it then.
  const connectorAccessApproval = new AccessApprovalService({
    db,
    requests: createApprovalRequests(db, () => refs.connectorAgentRequests),
    ...(managedConnectorAuthority && { managedAuthority: managedConnectorAuthority }),
    events: accessChangeEvents,
    // Who approved, as the person's card shows it: the name and avatar at approval time.
    approverSnapshot: (agentId) => {
      const agent = refs.meshCore?.get(agentId);
      if (!agent) return undefined;
      return {
        displayName: agent.displayName ?? agent.name,
        ...(agent.color ? { color: agent.color } : {}),
        ...(agent.icon ? { icon: agent.icon } : {}),
      };
    },
  });
  const connectorEventDestinations = {
    authorize: (
      owner: ConnectorOwnerAuthority,
      agentId: string,
      destination: import('@dorkos/shared/connector-event-schemas').ConnectorEventDestination
    ): boolean => {
      if (!connectorOwnsAgent(owner, agentId)) return false;
      if (destination.kind === 'agent') return destination.id === agentId;
      if (destination.kind === 'room') {
        const agentPath = refs.meshCore?.getProjectPath(agentId);
        return authorizeRoomDestination(roomService, destination.id, agentPath);
      }
      const binding = refs.adapterManager?.getBindingStore()?.getById(destination.id);
      return Boolean(
        binding &&
        binding.agentId === agentId &&
        binding.enabled &&
        binding.canInitiate &&
        binding.chatId &&
        refs.adapterManager
          ?.listAdapters()
          .some((adapter) => adapter.config.id === binding.adapterId && adapter.config.enabled)
      );
    },
  };
  const connectorEventService = new ConnectorSubscriptionService(
    connectorEventSubscriptions,
    connectorRegistry,
    connectorEventDestinations
  );
  const managedEventConsent = {
    reconcile: (id: string, version: number, signal: AbortSignal) =>
      managedConnectorAuthority.reconcileEventSubscription(id, version, signal),
    ready: (id: string, version: number) =>
      managedConnectorAuthority.eventSubscriptionReady(id, version),
    stage: (id: string, version: number) =>
      managedConnectorAuthority.stageEventSubscriptionChange(id, version),
  };
  // A removed mini app's routed subscriptions end through this port, audited (§10.3).
  wireAppEventRoutes(db, managedEventConsent.stage);
  const connectorEventGrants = new ConnectorEventGrantService(
    connectorEventSubscriptions,
    connectorEventService,
    connectorEventDestinations,
    managedEventConsent
  );
  const connectorEventSessionSource = new ConnectorEventSessionSourceAdapter(
    connectorEventSubscriptions,
    connectorEventSettings,
    managedEventConsent,
    new CanonicalConnectorEventSessionTarget({
      db,
      sessions: runtimeRegistry,
      ownsAgent: connectorOwnsAgent,
    }),
    connectorBootEpoch
  );
  runtimeRegistry.setNotificationChatRekey(connectorEventSessionSource.rekeyKeptChat);
  const connectorEventPull = new ManagedConnectorEventPullService(
    getCloudLinkManager(),
    connectorEventIngress,
    () => {
      const linkGeneration = getCloudLinkManager().managedConnectorMaterialDigest();
      if (!linkGeneration) return undefined;
      const row = db.$client
        .prepare(
          "SELECT execution_config_generation FROM connector_provider_instances WHERE id = ? AND mode = 'managed' AND status = 'available'"
        )
        .get(managedCloudProviderInstanceId) as { execution_config_generation: number } | undefined;
      return row
        ? {
            providerInstanceId: managedCloudProviderInstanceId,
            providerGeneration: row.execution_config_generation,
            linkGeneration,
          }
        : undefined;
    }
  );
  const connectorAppActions = new ConnectorAppActionsService({
    db,
    registry: connectorRegistry,
    dorkHome,
  });
  // A logo's source is looked up in the kept app lists only, never listed.
  const catalogLogos = new CatalogLogoService({
    dorkHome,
    logoUrlFor: (serviceSlug) => connectorRegistry.keptLogoUrl(serviceSlug),
  });
  const connectorOperatorQueries = new ConnectorOperatorQueryService({
    db,
    registry: connectorRegistry,
    keptLogos: () => catalogLogos.keptServiceIds(),
    recoverManagedProvider: () => connectorBootstrapper.recoverManagedCloud(),
    appConnections: () => connectorBootstrapper.appConnections(),
    wayHealth: (providerInstanceId, toolkit) =>
      connectorBootstrapper.wayHealth(providerInstanceId, toolkit),
    ...(refs.adapterManager && { relay: refs.adapterManager }),
    agentOwnership: { ownsAgent: connectorOwnsAgent },
    managedUsage: getCloudLinkManager(),
    sessions: {
      resolveSessionAgent: async (owner, sessionId) => {
        if (
          owner.kind !== connectorOwner.kind ||
          owner.kind !== 'local_install' ||
          owner.installationId !== connectorOwner.installationId
        ) {
          return undefined;
        }
        const agentPath = await runtimeRegistry.getSessionAgentPath(sessionId);
        const agent = agentPath ? refs.meshCore?.getByPath(agentPath) : undefined;
        return agent ? { agentId: agent.id } : undefined;
      },
    },
  });
  const connectorAuthorization = new ConnectorExecutionAuthorizationService(
    db,
    connectorRegistry,
    { ownsAgent: connectorOwnsAgent },
    (providerInstanceId, toolkit) => connectorBootstrapper.wayHealth(providerInstanceId, toolkit)
  );
  // A checked read-only Linear query (DOR-5645): the same stores and the same way health.
  const linearQueryAuthorization = new LinearQueryAuthorization(db, connectorRegistry, (id, kit) =>
    connectorBootstrapper.wayHealth(id, kit)
  );
  const connectorProgramPrincipals = new ConnectorProgramPrincipalService(db);
  const connectorRuntimePrincipals = refs.meshCore
    ? new ConnectorRuntimePrincipalService({
        db,
        authority: new CanonicalConnectorRuntimeAuthorityResolver({
          sessions: runtimeRegistry,
          mesh: refs.meshCore,
          owner: connectorOwner,
        }),
        threadKeys: connectorThreadKeys,
      })
    : undefined;
  if (connectorRuntimePrincipals) await connectorRuntimePrincipals.initializeBoot();
  docChannelRuntimePrincipals.current = connectorRuntimePrincipals;

  const requestAuthority =
    connectorRuntimePrincipals && refs.meshCore
      ? new CanonicalConnectorAgentRequestAuthority({
          db,
          sessions: runtimeRegistry,
          mesh: refs.meshCore,
          owner: connectorOwner,
        })
      : undefined;
  const handoffTerminalSource = new HandoffTerminalSource(db, new HandoffOutboxStore(db));
  const connectorPrivateSources = requestAuthority
    ? [
        new ConnectorAgentRequestSourceAdapter(
          db,
          requestAuthority,
          connectorBootEpoch,
          connectorEventGrants
        ),
        connectorEventSessionSource,
      ]
    : [];
  const docBatchAdmission = new DocBatchAdmission({
    db,
    store: docChannelHttp.channels,
    grants: docChannelHttp.grants,
    lifecycle: canvasDocuments.lifecycle,
    queue: messageQueueStore,
    bootEpoch: connectorBootEpoch,
    existingSources: [...connectorPrivateSources, handoffTerminalSource],
    beforeClaim: privateDocTurnBudget,
  });
  const recoveredPrivateAttempts = docBatchAdmission.initializeBoot();
  const privateAcceptance = docBatchAdmission.acceptance;
  if (recoveredPrivateAttempts > 0)
    logger.warn('[session messages] Quarantined interrupted private messages', {
      count: recoveredPrivateAttempts,
    });
  return {
    connectorSignIns,
    connectorReconciliation,
    connectorGrantExclusions: grantAccess.exclusions,
    connectorAgentAllowances: grantAccess.allowances,
    connectorAccessNarrowing,
    connectorAccessApproval,
    connectorAuthenticationFlows,
    connectorLifecycle,
    connectorManagementReviews,
    connectorUsage,
    managedUsageMirrors,
    connectorOwnsAgent,
    connectorEventDestinations,
    connectorEventService,
    managedEventConsent,
    connectorEventGrants,
    connectorEventSessionSource,
    connectorEventPull,
    connectorAppActions,
    catalogLogos,
    connectorOperatorQueries,
    connectorAuthorization,
    linearQueryAuthorization,
    connectorProgramPrincipals,
    connectorRuntimePrincipals,
    requestAuthority,
    docBatchAdmission,
    privateAcceptance,
    handoffTerminalSource,
  };
}

/** What {@link wireConnectorServices} hands the steps after it. */
export type WireConnectorServicesResult = Awaited<ReturnType<typeof wireConnectorServices>>;
