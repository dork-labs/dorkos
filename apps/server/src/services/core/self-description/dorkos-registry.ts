/**
 * The single composition root for DorkOS's Capability Registry (spec
 * `capability-registry`, task 2.3).
 *
 * {@link composeDorkOsCapabilityRegistry} folds the migrated domains — operator, marketplace,
 * and the self-description domain — into ONE immutable registry. Composing them together
 * (rather than one registry per surface) is what restores cross-domain duplicate detection:
 * a tool name or capability id claimed by two different domains throws at boot. It then
 * back-writes the composed registry onto the shared dependency bag so `capabilities.list`
 * can serialize the registry it belongs to (the late-binding self-reference; see `capabilities-domain.ts`).
 *
 * A domain is included only when its service handles are present in `deps`:
 * `operatorDeps` gates the operator domain, `marketplaceDeps` the marketplace
 * domain, `roomDeps` the rooms domain, a kit runner that runs it the session
 * domain, `chatMessageDeps` the chat domain, `auditDeps` the audit domain, `agentPauseDeps` the agent pause domain, `linkDeps` the link domain, `localBrowserDeps` the local browser domain, and the memory, `ui` and self-description
 * domains are always present. Every included domain's `assertDeps` runs inside
 * `composeRegistry`, so a domain admitted without its deps fails fast at boot.
 *
 * @module services/core/self-description/dorkos-registry
 */
import { noopLogger } from '@dorkos/shared/logger';

import {
  composeRegistry,
  isTrustedCaller,
  type CapabilityDeps,
  type CapabilityDomain,
  type CapabilityInvocationObserver,
  type CapabilityRegistry,
} from '../capabilities/index.js';
import { operatorDomain } from '../operator/operator-capabilities.js';
import { operatorActivityDomain } from '../../record/activity/activity-capability.js';
import { marketplaceDomain } from '../../marketplace-mcp/marketplace-capabilities.js';
import { marketplaceReadsDomain } from '../../marketplace/doors/marketplace-read-capabilities.js';
import { marketplaceDoorsDomain } from '../../marketplace/doors/marketplace-door-capabilities.js';
import { defaultAgentDomain } from '../config/default-agent/default-agent-capability.js';
import { connectorDomain } from '../../connectors/connector-capabilities.js';
import { connectorExecutionDomain } from '../../connectors/execution/execution-capabilities.js';
import { agentShellDomain } from '../../connectors/agent-shell/agent-shell-capabilities.js';
import { connectorHoldDomain } from '../../connectors/execution/hold-capabilities.js';
import { mcpDomain } from '../../mesh/mcp-capabilities.js';
import { ROOM_DOMAINS } from '../../rooms/doors/index.js';
import { memoryDomain } from '../../memory/memory-capabilities.js';
import { kitDomain, kitRuns } from '../capabilities/kit/kit-capabilities.js';
import { compactionKitTool } from '../../session/agent-compaction/compaction-capabilities.js';
import { chatDomain } from '../../conversations/chat-messages/chat-capabilities.js';
import { todoPromisesDomain } from '../../todos/todo-promise-capabilities.js';
import { todosDomain } from '../../todos/todo-capabilities.js';
import { todoPromiseHttpDomain, todoViewDomain } from '../../todos/todo-http-capabilities.js';
import { todoPromiseWriteDomain, todoWriteDomain } from '../../todos/todo-write-capabilities.js';
import { workQueueDomain } from '../../work-queue/work-queue-capabilities.js';
import { workQueuePersonDomain } from '../../work-queue/work-queue-person-capabilities.js';
import { meshDomain } from '../../mesh/doors/mesh-capabilities.js';
import { globalMcpPersonDomain } from '../../mesh/global-mcp/global-mcp-person-capabilities.js';
import { telemetryDestinationDomain } from '../../telemetry/sink/destination-capabilities.js';
import { pageDomain, publishingDomain } from '../../publishing/index.js';
import { programDomain } from '../auth/programs/program-capabilities.js';
import { CONNECTION_OWNER_DOOR_DOMAINS } from '../../connectors/owner-access/owner-door-domains.js';
import { extensionPersonDomain } from '../../extensions/http-capabilities/extension-person-capabilities.js';
import { extensionListDomain } from '../../extensions/http-capabilities/extension-list-capabilities.js';
import { extensionDecisionListDomain } from '../../extensions/http-capabilities/extension-decision-list-capability.js';
import { notificationReadDomain } from '../../notifications/reads/notification-read-capabilities.js';
import { pushDoorDomain } from '../../notifications/doors/push-door-capabilities.js';
import { continueOptionsDomain } from '../../core/runtime-doors/continue-options-capability.js';
import { clientErrorDomain } from '../../telemetry/reporters/client-error-capability.js';
import { feedbackHistoryDomain } from '../../telemetry/reporters/feedback-history-capability.js';
import { workbenchPortCheckDomain } from '../runtime-doors/port-check-capability.js';
import { sessionLocationDomain } from '../runtime-doors/session-locations/session-location-capability.js';
import { terminalCloseDomain } from '../runtime-doors/terminal-close-capability.js';
import { profileDoorDomain } from '../../identity/doors/profile-capabilities.js';
import { readStateDoorDomain } from '../../identity/doors/read-state-capability.js';
import { canvasDocReadDomain } from '../../canvas/doc-channel/doors/doc-read-capabilities.js';
import { workClaimDomain } from '../../conversations/claims/work-claim-capabilities.js';
import { programClaimDomain } from '../../conversations/claims/program-claim-capabilities.js';
import { programClaimNotes } from '../../conversations/claims/program-claim-service.js';
import { programNamesOf } from '../auth/programs/program-store.js';
import { workGraphDomain } from '../../work-graph/work-graph-capabilities.js';
import { heartbeatDomain } from '../../heartbeats/heartbeat-capabilities.js';
import { runsDomain } from '../../runs/run-capabilities.js';
import { agentSendDomain } from '../../runs/sends/send-capability.js';
import { wakesDomain } from '../../runs/wakes/wake-capabilities.js';
import { runtimeMoveDomain } from '../runtime-doors/runtime-move-capabilities.js';
import { spaceComputersDomain } from '../../space-computers/space-computer-capabilities.js';
import { taskViewDomain } from '../../tasks/view/task-view-capabilities.js';
import { tasksAgentToolsDomain } from '../../tasks/agent-tools/task-agent-capabilities.js';
import { coreAgentToolsDomain } from '../operator/agent-tools/core-agent-capabilities.js';
import { relaySettingsAgentToolsDomain } from '../../relay/agent-tools/relay-settings-capabilities.js';
import { relayTraceAgentToolsDomain } from '../../relay/agent-tools/trace-capabilities.js';
import { relaySetupReadDomain } from '../../relay/setup-reads/relay-setup-read-capabilities.js';
import { claimFeedDomain } from '../../relay/claim-feed/claim-feed-capabilities.js';
import { RELAY_BUS_DOMAINS } from '../../relay/bus-doors/relay-bus-capabilities.js';
import { meshAgentToolsDomain } from '../../mesh/agent-tools/mesh-agent-capabilities.js';
import { extensionBuilderToolsDomain } from '../../extensions/builder-tools/builder-tool-capabilities.js';
import { relayMessageAgentToolsDomain } from '../../relay/agent-tools/relay-message-capabilities.js';
import { spinOffDomains } from '../operator/agent-tools/managed-start-capabilities.js';
import {
  agentsCreateAgentToolsDomain,
  runtimesAccountToolsDomain,
} from '../operator/agent-tools/account-agent-capabilities.js';
import { runtimesUsageBreakdownDomain } from '../operator/agent-tools/usage-breakdown-capability.js';
import { runtimesMaxAgentChatsDomain } from '../operator/agent-chats/max-agent-chats-capability.js';
import { CAPABILITY_SERVICES } from '../capabilities/declarations/requires.js';
import { runningServicesOf } from './running-services.js';
import { createSessionReadsDomain } from '../../session/reads/session-read-capabilities.js';
import { auditTrail } from '../../record/audit/audit-trail.js';
import { runtimeRegistry } from '../runtime-registry.js';
import { runtimeReadsDomain } from '../runtime-doors/runtime-read-capabilities.js';
import { computerReadsDomains } from '../runtime-doors/computer-read-capabilities.js';
import { createSignInLandingDomain } from '../sign-in-landing/sign-in-landing-capabilities.js';
import { projectsDomain } from '../../projects/project-capabilities.js';
import { teamDomain } from '../../identity/team-capabilities.js';
import { CLOUD_FOLDER_READS } from '../cloud/cloud-read-capabilities.js';
import { createCloudDomains } from '../cloud/doors/cloud-domains.js';
import { communityMoveUploads } from '../cloud/community-move-upload.js';
import { onboardingDomain } from '../onboarding/welcome-capability.js';
import { spendingDomain } from '../../connectors/spending/spending-read-capability.js';
import { getCloudLinkManager } from '../auth/cloud-link.js';
import { connectionAccessDomain } from '../../connectors/owner-access/owner-access-capabilities.js';
import { providerKeyDomain } from '../../connectors/provider-keys/provider-key-capabilities.js';
import { spacesEnabled } from '../../communities/spaces-config.js';
import {
  stopBackgroundWorkCapability,
  turnControlDomain,
} from '../runtime-doors/turn-control-capabilities.js';
import { chatWindowDomain } from '../runtime-doors/chat-window-capabilities.js';
import { filesDomain } from '../directory/file-capabilities.js';
import { docChannelDomain } from '../../canvas/doc-channel/grant-capabilities.js';
import { browserSeatKitTools } from '../../session/browser-seat/ui-capabilities.js';
import { canvasSeatDomain } from '../../canvas/seat/session-document-capability.js';
import { roomsSeatDomain } from '../../rooms/seat/room-canvas-state-capability.js';
import { capabilitiesDomain } from './capabilities-domain.js';
import { agentInstructionsKitTool } from '../../runtimes/context-preview/instructions-capability.js';
import { permissionsDomain } from '../permissions/permission-capabilities.js';
import { permissionViewsDomain } from '../permissions/agent-permission-views.js';
import { auditDomain, readerFor } from '../../record/audit/audit-capabilities.js';
import { readableSessionIds } from '../../record/audit/session-visibility.js';
import { chatTitleOf } from '../../conversations/chat-messages/chat-message-wiring.js';
import { chatReadSources } from '../turn-power/chat-outside-words.js';
import { markCallerTurnWithSources } from '../capabilities/mark-caller-turn.js';
import { createWorkGraphReadDomain } from '../../work-graph/reads/work-graph-read-capabilities.js';
import { agentPauseDomain } from '../../mesh/pause/pause-capabilities.js';
import { approvalsDomain } from '../approvals/approval-withdraw-capability.js';
import { linkDomain } from '../links/link-capabilities.js';
import { createLocalBrowserKitTools } from '../../session/local-browser/capabilities.js';
import type { LocalBrowserService } from '../../session/local-browser/service.js';
import { directoryDomain } from '../directory/directory-capabilities.js';
import { createDocumentsDomain } from '../../docs/doors/doc-link-capabilities.js';
import { docReads } from '../../docs/doc-reads.js';
import { diffKitTools } from '../../diff/diff-capabilities.js';
import { kitHomeDomain } from '../capabilities/kit/kit-home-capabilities.js';
import { createInProcessKitRunner } from '../capability-kit/capability-kit.js';
import {
  chatReadCheck,
  workspaceChatsFilter,
} from '../../record/audit/chat-read/chat-read-check.js';
import { workspaceKitTools } from '../../workspace/workspace-capabilities.js';
import { templatesDomain } from '../agent-templates/template-catalog.js';
import { homeSkillDomain } from '../runtime-doors/home-skill-capability.js';
import { settingsDoors } from '../runtime-doors/settings/settings-doors.js';
import { pendingApprovalsDomain } from '../approvals/doors/approval-pending-capability.js';
import { ownerFactorsDomain } from '../auth/factors/owner-factors-capability.js';
import { shapeListDomain } from '../../shapes/shape-list-capability.js';
import { sessionRelayDomain } from '../session-relay-doors/session-relay-capabilities.js';
import { createLanAccessReadDomain } from '../lan-access/lan-access-capabilities.js';
import { createRemoteAccessDomains } from '../remote/reads/remote-access-report-capability.js';

/** `compact_my_session`, a computer tools kit tool, listed where a kit runner runs it (§5.9). */
const sessionDomain = kitDomain('session', [compactionKitTool]);
/** `agent_instructions`, a kit tool: it reads this computer's runtimes, and needs no service. */
const instructionsRunner = createInProcessKitRunner([agentInstructionsKitTool], {
  logger: noopLogger,
});
const instructionsDomain = kitDomain(
  'instructions',
  [agentInstructionsKitTool],
  instructionsRunner
);
/**
 * The diff review: kit tools run on the home only, after its chat check (ruling 3a).
 *
 * @internal Exported for tests, which compose it alone; production composes it here.
 */
export const diffDomain = kitHomeDomain('diff', diffKitTools, {
  check: chatReadCheck('DIFF_SESSION_NOT_FOUND'),
});
declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Present when the local browser service can accept an explicit human choice. */
    localBrowserDeps?: LocalBrowserService;
  }
}

/**
 * The Agent browser's tools: home-only kit tools until W15.
 *
 * @param service - The Agent browser service.
 */
export function createLocalBrowserDomain(service: LocalBrowserService): CapabilityDomain {
  return kitHomeDomain('local_browser', createLocalBrowserKitTools(service));
}

/**
 * The browser seat's tools: home-only kit tools, out of `kit.call` until W15.
 *
 * @internal Exported for tests, which compose it alone; production composes it here.
 */
export const uiDomain = kitHomeDomain('ui', browserSeatKitTools);

/**
 * The workspace reads and the pin: home-only kit tools; the home filters the list's chats.
 *
 * @internal Exported for tests, which compose it alone; production composes it here.
 */
export const workspacesDomain = kitHomeDomain('workspaces', workspaceKitTools, (id) =>
  id === 'workspaces.list'
    ? { filter: workspaceChatsFilter }
    : id === 'workspaces.get'
      ? {
          listing: {
            httpErrors: { 404: { description: '`not_found`: no workspace has that id.' } },
          },
        }
      : id === 'workspaces.read_ports'
        ? {
            listing: {
              httpErrors: {
                404: { description: '`not_found`: the folder is in no managed workspace.' },
              },
              network: 'handler-rules',
            },
          }
        : {}
);

/**
 * The chat family with a person's "Stop all background work" beside
 * `chat.send` and `chat.read` (DOR-3844). Declared with the turn controls,
 * which own the computer-side wiring, and joined to the chat domain here.
 */
const chatDomainWithStops = {
  ...chatDomain,
  capabilities: [...chatDomain.capabilities, stopBackgroundWorkCapability],
};

/**
 * Where network access stands, read through a late import: the controller is built when
 * its module loads (it reads the auth cookie setting), and the registry must not build it
 * just by being imported (DOR-4978).
 */
async function readLanAccessStatus() {
  const { lanAccess } = await import('../lan-access/index.js');
  return lanAccess.status();
}

/** Where remote access stands, late-imported too: its coordinator is built on load (DOR-4978). */
async function readRemoteAccessReport() {
  const { managedRemoteCoordinator } = await import('../remote/live/managed-remote.js');
  return managedRemoteCoordinator.report();
}

/** The doors a server serves only with their dependency, as their hand routes were mounted. */
const doors = settingsDoors({
  pendingApprovalDeps: pendingApprovalsDomain,
  shapeListDeps: shapeListDomain,
});

/**
 * The DorkOS account's reads and doors (DOR-4978), handed the link manager and the hosted-space
 * switch here, which live in other domains.
 */
const cloudDomains = createCloudDomains({
  ...CLOUD_FOLDER_READS,
  linkSummary: () => getCloudLinkManager().getSummary(),
  startLink: (options) => getCloudLinkManager().startLink(options),
  cancelLink: () => getCloudLinkManager().cancelLink(),
  checkLink: () => getCloudLinkManager().checkLink(),
  unlink: () => getCloudLinkManager().unlink(),
  spacesEnabled,
  uploads: communityMoveUploads,
});

/**
 * The work graph's reads (DOR-4970), handed what they take from other domains
 * here, at the composition root: the audit read side's reader rule, a chat's
 * title and whether it holds outside words, the turn mark, whether a call
 * names a person (DOR-4972's read reads a caller nobody named as no owner), and what the
 * owner reads of a program that held a claim (DOR-5463). Each is read when a call runs,
 * never when this module loads.
 *
 * @internal Exported for testing.
 */
export const workGraphReadDomain = createWorkGraphReadDomain({
  readerOf: (audit, context) => readerFor(audit, context),
  readable: (reader, chatIds) => readableSessionIds(reader, chatIds),
  titleOf: (chatId) => chatTitleOf(chatId),
  markTitleSources: (context, chatIds) =>
    markCallerTurnWithSources(context, chatIds.flatMap(chatReadSources), 'work-graph-read'),
  // A userId is not proof of the person: a program key resolves to one, and so do `/mcp`
  // calls and an agent's tool call in a chat (Security, DOR-4972).
  namesPerson: (context) =>
    context?.request?.personOnRestPath === true || isTrustedCaller(context?.trusted),
  // The owner's view of a program's span (DOR-5463): its name from the key table, its note
  // from the program claim lock. A key that is gone is left out, and reads as removed.
  programFacts: (db, ref, keyIds) => {
    const notes = programClaimNotes(db, ref, keyIds);
    return new Map(
      [...programNamesOf(db, keyIds)].map(([keyId, name]) => [
        keyId,
        { name, note: notes.get(keyId) ?? null },
      ])
    );
  },
});

/**
 * The app's chat reads (DOR-4978), handed the session read guard's rule and the
 * runtime registry's two lookups here, at the composition root. Each is read
 * when a call runs, never when this module loads.
 *
 * @internal Exported for testing.
 */
export const sessionReadsDomain = createSessionReadsDomain({
  mayRead: (context, chatId) =>
    readableSessionIds(readerFor({ accounts: auditTrail()?.accounts }, context), [chatId]).has(
      chatId
    ),
  runtimeTypeOf: (chatId) => runtimeRegistry.getSessionRuntimeType(chatId),
  settingsOf: (chatId) => runtimeRegistry.getSessionSettings(chatId),
});

/**
 * Compose the whole DorkOS capability registry from whichever domains `deps`
 * enables, then back-write it onto `deps` for the self-description capability.
 *
 * @param deps - The boot-time dependency bag. `operatorDeps` includes the
 *   operator domain; `marketplaceDeps` the marketplace domain; `connectorDeps`
 *   the connector domain; `mcpDeps` the MCP-server-management domain; `roomDeps`
 *   the rooms domain; the self-description domain is always included. The composed
 *   registry is written back onto `deps.registry`.
 * @param onInvocation - Optional observer called after every invocation. Boot
 *   passes the Activity attribution observer so an identified agent's calls are
 *   recorded in the feed (spec `agent-trust` §3.1); omitted in unit tests.
 * @returns The frozen, ready-to-serve registry.
 */
export function composeDorkOsCapabilityRegistry(
  deps: CapabilityDeps,
  onInvocation?: CapabilityInvocationObserver
): CapabilityRegistry {
  const domains: CapabilityDomain[] = [];
  // The feed is on every server; `operatorDomain` carries it when it starts.
  if (deps.operatorDeps) domains.push(operatorDomain);
  else if (deps.activityDeps) domains.push(operatorActivityDomain);
  // The tools, and the reads and bookkeeping doors on `/api/marketplace/*` over the same
  // services (DOR-4978).
  if (deps.marketplaceDeps) {
    domains.push(marketplaceDomain, marketplaceReadsDomain, marketplaceDoorsDomain);
  }
  if (deps.connectorDeps) domains.push(connectorDomain);
  if (deps.connectorExecutionDeps) domains.push(connectorExecutionDomain, connectorHoldDomain);
  // On every server, so the document and the routes agree; with no connected apps they say so.
  domains.push(agentShellDomain);
  if (deps.mcpDeps) domains.push(mcpDomain);
  // The MCP servers a person adds for every agent, on `/api/mcp-servers` (DOR-4978).
  if (deps.globalMcpPersonDeps) domains.push(globalMcpPersonDomain);
  // Where usage data goes, on `/api/telemetry-destinations` (DOR-5000).
  if (deps.telemetryDestinationDeps) domains.push(telemetryDestinationDomain);
  // Published pages and the DorkOS Publish key (spec publish-and-share §8, PS5).
  if (deps.publishingDeps) domains.push(pageDomain, publishingDomain);
  // The owner's programs, on `/api/programs` (DOR-5313).
  if (deps.programDeps) domains.push(programDomain);
  // The owner's connection doors, on `/api/connectors` behind the account-decision bar (DOR-4978).
  if (deps.connectionOwnerDeps) domains.push(...CONNECTION_OWNER_DOOR_DOMAINS);
  // The owner's access doors and the provider statuses, on `/api/connectors` (DOR-4978).
  // The spend limit read sits behind the account-decision bar the connector doors wire.
  if (deps.connectionAccessDeps) domains.push(connectionAccessDomain, spendingDomain);
  if (deps.providerKeyDeps) domains.push(providerKeyDomain);
  // The person's extension doors, on `/api/extensions` behind the person bar, and the
  // mini app lists beside them, which any caller reads (DOR-4978).
  if (deps.extensionPersonDeps) domains.push(extensionPersonDomain, extensionListDomain);
  // The mini app decisions in the person's Inbox, on every server (DOR-4978).
  if (deps.extensionDecisionListDeps) domains.push(extensionDecisionListDomain);
  // The Inbox's history and read state, on `/api/notifications` wherever the server keeps
  // one, and the push devices beside it (DOR-4978).
  if (deps.notificationReadDeps) domains.push(notificationReadDomain);
  if (deps.pushDoorDeps) domains.push(pushDoorDomain);
  // The person's profile writes and read cursors, each on the caller's room author (DOR-4978).
  if (deps.profileDoorDeps) domains.push(profileDoorDomain);
  if (deps.readStateDoorDeps) domains.push(readStateDoorDomain);
  if (deps.canvasDocReadDeps) domains.push(canvasDocReadDomain);
  // Chat from the web, on `/api/session-relay` (DOR-4978).
  if (deps.sessionRelayDeps) domains.push(sessionRelayDomain);
  // The chat-connection setup reads on `/api/relay`, while chat connections run (DOR-4978).
  if (deps.relaySetupReadDeps) domains.push(relaySetupReadDomain);
  // The claim feed on `/api/relay/unclaimed-chats`, where its hand routes were (DOR-4978).
  if (deps.claimFeedDeps) domains.push(claimFeedDomain);
  // Relay's message and connection doors, on every server: while Relay or its chat-connection
  // manager is off, each path's precheck answers the `/api` 404 first (DOR-4978).
  domains.push(...RELAY_BUS_DOMAINS);
  // The room reads on their REST paths, beside the room tools (DOR-4978).
  if (deps.roomDeps) domains.push(...ROOM_DOMAINS);
  if (kitRuns(deps, sessionDomain)) domains.push(sessionDomain);
  if (deps.chatMessageDeps) domains.push(chatDomainWithStops);
  if (deps.todoPromiseDeps) domains.push(todoPromisesDomain);
  // The promise list and a person's "add a promise", on their REST paths (DOR-4978).
  if (deps.todoPromiseHttpDeps) domains.push(todoPromiseHttpDomain);
  if (deps.todoDeps) domains.push(todosDomain);
  if (deps.todoViewDeps) domains.push(todoViewDomain);
  // A person's to-do writes and promise changes (DOR-4978).
  if (deps.todoPromiseWriteDeps) domains.push(todoPromiseWriteDomain);
  if (deps.todoWriteDeps) domains.push(todoWriteDomain);
  if (deps.workQueueDeps) domains.push(workQueueDomain);
  if (deps.workQueuePersonDeps) domains.push(workQueuePersonDomain);
  // The agent registry's doors on `/api/mesh/*`, when the mesh started (DOR-4978).
  if (deps.meshDeps) domains.push(meshDomain);
  if (deps.workClaimDeps) domains.push(workClaimDomain);
  // A program's claims on work, on `/api/program-claims` behind the program bar (DOR-5463).
  if (deps.programClaimDeps) domains.push(programClaimDomain);
  if (deps.workGraphDeps) domains.push(workGraphDomain);
  // The work graph's reads take their reader and roster from the audit deps (DOR-4970).
  if (deps.auditDeps) domains.push(auditDomain, workGraphReadDomain);
  if (deps.agentPauseDeps) domains.push(agentPauseDomain);
  // Sending to an agent directly (spec `send-to-an-agent` §4, DOR-5319).
  if (deps.directSendDeps) domains.push(agentSendDomain);
  if (deps.approvalWithdrawDeps) domains.push(approvalsDomain);
  if (deps.linkDeps) domains.push(linkDomain);
  if (deps.localBrowserDeps) domains.push(createLocalBrowserDomain(deps.localBrowserDeps));
  // Unconditional, unlike every domain above it: memory has no service handle to
  // switch off. Every install has a filesystem, the builtin provider needs
  // nothing else, and an agent that could not save what it learns is the defect
  // this domain exists to fix — so there is no configuration under which the
  // right answer is to leave the verb out. The `ui` verbs are unconditional for
  // the same reason: there is no handle to switch off. Every session has a
  // window, and the canvas it reads is resolved per call.
  domains.push(memoryDomain, uiDomain, docChannelDomain, capabilitiesDomain);
  // Unconditional too: every agent already receives the text it reads, and the
  // builders it reaches need no service handle (spec `context-viewer` phase 3).
  // Nor do the seat's inner canvas and rooms calls (§5.11), resolved per call.
  domains.push(instructionsDomain, canvasSeatDomain, roomsSeatDomain);
  // Unconditional too: every agent may read its own permissions and ask past a
  // Blocked one (spec `agent-permissions` D8, D9). The request tool reaches the
  // action it asks for through `deps.registry`, back-written below.
  // One agent's permissions and level; still starting until boot sets their reader (DOR-4978).
  domains.push(permissionsDomain, permissionViewsDomain);
  // Unconditional too: `end_beat` needs no service handle, and outside a beat
  // it refuses on its own (`NOT_A_BEAT`), so there is nothing to switch off.
  domains.push(heartbeatDomain);
  // Unconditional too: a chat's runs are read from the run record every server
  // keeps, and before startup wires it the read says DorkOS is still starting.
  // A person continues a started chat on another runtime (ADR 261130-135004).
  domains.push(runsDomain, wakesDomain, runtimeMoveDomain);
  // Unconditional too: the computer record's doors say DorkOS is still starting until boot
  // installs the store (spec `space-computer-contract` §8, W5).
  domains.push(spaceComputersDomain);
  // The app's task reads (DOR-4978); they say so themselves when Tasks is not running.
  domains.push(taskViewDomain);
  // Unconditional, as their hand rows were (C9a): the settings list them, and with no tool
  // deps every call answers that Tasks is off.
  domains.push(tasksAgentToolsDomain);
  // Unconditional too (C9b): the four core tools, which answer that DorkOS is still starting
  // until the tool deps exist.
  domains.push(coreAgentToolsDomain);
  // Unconditional too (C9b): the chat-connection tools, listed and run only while the
  // chat-connection manager runs (`requires`).
  // Unconditional too (C9b): the trace tools, listed and run only while Relay runs (`requires`).
  domains.push(relaySettingsAgentToolsDomain, relayTraceAgentToolsDomain);
  // Unconditional too (C9b): the agent directory tools. Mesh has no switch, so they need no
  // service; with no registry (a failed start) each answers that the directory is off.
  domains.push(meshAgentToolsDomain);
  // Unconditional too (C9b): the account tools and `create_agent`, which refuse with nothing wired,
  // and who used an account's window (DOR-3590), which refuses the same way.
  // And how many agent chats run at once, by the agent's access level (DOR-3441 follow-up).
  domains.push(
    runtimesAccountToolsDomain,
    runtimesUsageBreakdownDomain,
    runtimesMaxAgentChatsDomain,
    agentsCreateAgentToolsDomain
  );
  // Unconditional too (C9b): the mini app builder tools. The extension system has no switch, so
  // they need no service; with no extension manager each answers that it is not available.
  domains.push(extensionBuilderToolsDomain);
  // Unconditional too (C9b): the relay messaging and chat route tools, each listed and run
  // only while the service it needs runs (`requires`).
  domains.push(relayMessageAgentToolsDomain);
  // Unconditional too (C9b): `session_start`, which refuses with nothing wired.
  domains.push(...spinOffDomains(Boolean(deps.preparedStarts)));
  // The app's simplest chat reads (DOR-4978); each folds in the session read guard.
  domains.push(sessionReadsDomain);
  // The app's runtime setup reads and this computer's own reads (DOR-4978); they say so
  // themselves before the runtimes start.
  domains.push(runtimeReadsDomain, ...computerReadsDomains, projectsDomain, teamDomain);
  // The page a sign-in ends on, on every server as its hand routes were (DOR-4978).
  domains.push(createSignInLandingDomain());
  // Where network access stands, on every server as the hand route was (DOR-4978).
  domains.push(createLanAccessReadDomain(readLanAccessStatus));
  // Where remote access stands, and its two closes, on every server as before (DOR-4978).
  domains.push(...createRemoteAccessDomains(readRemoteAccessReport));
  // A person stops a chat or a task, reads its queue, a window's reads and report (starting until
  // the session routes wire them), where a chat out of usage could continue, the DorkOS account's
  // reads and doors, and DorkBot's welcome, on every server as the hand routes were (DOR-4978).
  domains.push(turnControlDomain, chatWindowDomain, ...cloudDomains, onboardingDomain);
  if (deps.continueOptionsDeps) domains.push(continueOptionsDomain);
  // Unconditional too: the folder picker, the diff review, the workspace reads, the file browser
  // and the docs read what every server has, so their paths answer wherever the hand routes did
  // (DOR-4978); the file save says so itself until boot hands it the writer.
  domains.push(
    directoryDomain,
    diffDomain,
    workspacesDomain,
    filesDomain,
    createDocumentsDomain(docReads)
  );
  // The crash-report intake, the dev-server port check, closing a terminal and the default
  // agent, each where its hand route answered (DOR-4978); the template list reads the data
  // directory the template routes write.
  if (deps.clientErrorDeps) domains.push(clientErrorDomain);
  // This install's own feedback reports, where the feedback routes were mounted: every server.
  if (deps.feedbackHistoryDeps) domains.push(feedbackHistoryDomain);
  if (deps.portCheckDeps) domains.push(workbenchPortCheckDomain);
  if (deps.terminalCloseDeps) domains.push(terminalCloseDomain);
  if (deps.sessionLocationDeps) domains.push(sessionLocationDomain);
  if (deps.defaultAgentDeps) domains.push(defaultAgentDomain);
  if (deps.templateDeps) domains.push(templatesDomain);
  // The sign-in checks, the instructions views, the approvals waiting, a project's agent files, a
  // folder's MCP servers and the installed Shapes, each where its hand routes were (DOR-4978).
  domains.push(ownerFactorsDomain, ...doors.servedWith(deps));
  if (deps.homeSkillTool) domains.push(homeSkillDomain);

  // Which services run: the one fact every projection reads a capability's `requires` by
  // (C9b). From the tool deps boot built, as Claude Code's session decided which hand tools
  // to list; a caller that hands in its own keeps it.
  deps.runningServices ??= () => runningServicesOf(deps);
  const registry = composeRegistry(domains, deps, onInvocation);
  // Back-write the composed registry so `capabilities.list` can serialize it.
  // Done immediately after composition, before any request is served — this is
  // the late-binding half of the self-reference.
  deps.registry = registry;
  return registry;
}

/**
 * Compose a projection-only registry of EVERY domain, for static OpenAPI export
 * (spec `capability-registry`, task 2.5).
 *
 * The OpenAPI document is generated by `scripts/export-openapi.ts` without
 * booting the server, so no live service handles exist. This composer includes
 * all domains unconditionally (unlike {@link composeDorkOsCapabilityRegistry},
 * which gates each domain on its deps) so every capability's `http` surface
 * projects into the document. The placeholder deps satisfy each domain's
 * `assertDeps` presence check and are never invoked: OpenAPI projection reads
 * only static capability metadata (`id`, `surfaces`, `input`/`output` schemas),
 * never `invoke`.
 *
 * **Every** is literal, and it is load-bearing well beyond OpenAPI. Production
 * has one caller — `core/openapi-registry.ts`, which projects this registry into
 * the document — and the rest are guards that assert against it:
 * `routes/__tests__/shapes.test.ts` proves no capability has claimed the
 * `shapes.apply` id `routes/shapes.ts` reserves, `core/__tests__/dorkos-tool-gate.test.ts`
 * builds its tool-tier lookup from it, and the in-session tool-exposure and
 * context-tool-names suites build their probe sessions from it. A domain missing
 * from this list is a domain none of them can see. `connectorExecutionDomain` was
 * missing from exactly here between #1635 — which added it to the boot composer
 * forty lines up and not to this one — and its restoration; because every
 * capability in that domain declares `surfaces: {}`, nothing projected changed
 * when it came back, which is precisely why the gap went unseen.
 * `__tests__/dorkos-registry.test.ts` pins this list against the boot composer
 * with every domain enabled, so the two cannot drift again.
 *
 * @returns The frozen registry over all domains, for documentation projection only.
 */
export function composeCapabilityRegistryForDocs(): CapabilityRegistry {
  const domains: CapabilityDomain[] = [
    operatorDomain,
    tasksAgentToolsDomain,
    coreAgentToolsDomain,
    relaySettingsAgentToolsDomain,
    relayTraceAgentToolsDomain,
    meshAgentToolsDomain,
    runtimesAccountToolsDomain,
    runtimesUsageBreakdownDomain,
    runtimesMaxAgentChatsDomain,
    agentsCreateAgentToolsDomain,
    extensionBuilderToolsDomain,
    relayMessageAgentToolsDomain,
    ...spinOffDomains(true),
    marketplaceDomain,
    marketplaceReadsDomain,
    marketplaceDoorsDomain,
    connectorDomain,
    connectorExecutionDomain,
    connectorHoldDomain,
    agentShellDomain,
    mcpDomain,
    globalMcpPersonDomain,
    telemetryDestinationDomain,
    pageDomain,
    publishingDomain,
    programDomain,
    ...CONNECTION_OWNER_DOOR_DOMAINS,
    extensionPersonDomain,
    extensionListDomain,
    extensionDecisionListDomain,
    notificationReadDomain,
    pushDoorDomain,
    profileDoorDomain,
    readStateDoorDomain,
    canvasDocReadDomain,
    sessionRelayDomain,
    relaySetupReadDomain,
    claimFeedDomain,
    ...RELAY_BUS_DOMAINS,
    ...ROOM_DOMAINS,
    sessionDomain,
    chatDomainWithStops,
    todoPromisesDomain,
    todoPromiseHttpDomain,
    todoPromiseWriteDomain,
    todosDomain,
    todoViewDomain,
    todoWriteDomain,
    workQueueDomain,
    workQueuePersonDomain,
    meshDomain,
    workClaimDomain,
    programClaimDomain,
    workGraphDomain,
    auditDomain,
    workGraphReadDomain,
    agentPauseDomain,
    agentSendDomain,
    approvalsDomain,
    linkDomain,
    createLocalBrowserDomain({} as NonNullable<CapabilityDeps['localBrowserDeps']>),
    memoryDomain,
    uiDomain,
    docChannelDomain,
    canvasSeatDomain,
    roomsSeatDomain,
    capabilitiesDomain,
    instructionsDomain,
    permissionsDomain,
    permissionViewsDomain,
    heartbeatDomain,
    runsDomain,
    wakesDomain,
    runtimeMoveDomain,
    spaceComputersDomain,
    taskViewDomain,
    sessionReadsDomain,
    runtimeReadsDomain,
    ...computerReadsDomains,
    projectsDomain,
    teamDomain,
    createSignInLandingDomain(),
    createLanAccessReadDomain(readLanAccessStatus),
    ...createRemoteAccessDomains(readRemoteAccessReport),
    turnControlDomain,
    chatWindowDomain,
    continueOptionsDomain,
    ...cloudDomains,
    onboardingDomain,
    spendingDomain,
    connectionAccessDomain,
    providerKeyDomain,
    directoryDomain,
    diffDomain,
    workspacesDomain,
    filesDomain,
    createDocumentsDomain(docReads),
    defaultAgentDomain,
    templatesDomain,
    ownerFactorsDomain,
    ...doors.all,
    homeSkillDomain,
    clientErrorDomain,
    feedbackHistoryDomain,
    workbenchPortCheckDomain,
    terminalCloseDomain,
    sessionLocationDomain,
  ];
  const deps: CapabilityDeps = {
    logger: noopLogger,
    operatorDeps: {} as CapabilityDeps['operatorDeps'],
    marketplaceDeps: {} as CapabilityDeps['marketplaceDeps'],
    defaultAgentDeps: {} as CapabilityDeps['defaultAgentDeps'],
    connectorDeps: {} as CapabilityDeps['connectorDeps'],
    connectorExecutionDeps: {} as CapabilityDeps['connectorExecutionDeps'],
    mcpDeps: {} as CapabilityDeps['mcpDeps'],
    globalMcpPersonDeps: {} as CapabilityDeps['globalMcpPersonDeps'],
    programDeps: {} as CapabilityDeps['programDeps'],
    telemetryDestinationDeps: {} as CapabilityDeps['telemetryDestinationDeps'],
    publishingDeps: {} as CapabilityDeps['publishingDeps'],
    connectionOwnerDeps: {} as CapabilityDeps['connectionOwnerDeps'],
    connectionAccessDeps: {} as CapabilityDeps['connectionAccessDeps'],
    providerKeyDeps: {} as CapabilityDeps['providerKeyDeps'],
    extensionPersonDeps: {} as CapabilityDeps['extensionPersonDeps'],
    extensionDecisionListDeps: {},
    notificationReadDeps: {} as CapabilityDeps['notificationReadDeps'],
    pushDoorDeps: {} as CapabilityDeps['pushDoorDeps'],
    continueOptionsDeps: {} as CapabilityDeps['continueOptionsDeps'],
    clientErrorDeps: {} as CapabilityDeps['clientErrorDeps'],
    feedbackHistoryDeps: {} as CapabilityDeps['feedbackHistoryDeps'],
    portCheckDeps: {} as CapabilityDeps['portCheckDeps'],
    terminalCloseDeps: {} as CapabilityDeps['terminalCloseDeps'],
    sessionLocationDeps: {} as CapabilityDeps['sessionLocationDeps'],
    profileDoorDeps: {} as CapabilityDeps['profileDoorDeps'],
    readStateDoorDeps: {} as CapabilityDeps['readStateDoorDeps'],
    canvasDocReadDeps: {} as CapabilityDeps['canvasDocReadDeps'],
    sessionRelayDeps: {} as CapabilityDeps['sessionRelayDeps'],
    relaySetupReadDeps: {} as CapabilityDeps['relaySetupReadDeps'],
    claimFeedDeps: {} as CapabilityDeps['claimFeedDeps'],
    roomDeps: {} as CapabilityDeps['roomDeps'],
    roomListDeps: {} as CapabilityDeps['roomListDeps'],
    kit: { runner: { runs: () => true } } as unknown as CapabilityDeps['kit'],
    chatMessageDeps: {} as CapabilityDeps['chatMessageDeps'],
    todoPromiseDeps: {} as CapabilityDeps['todoPromiseDeps'],
    todoDeps: {} as CapabilityDeps['todoDeps'],
    todoPromiseHttpDeps: {} as CapabilityDeps['todoPromiseHttpDeps'],
    todoViewDeps: {} as CapabilityDeps['todoViewDeps'],
    todoPromiseWriteDeps: {} as CapabilityDeps['todoPromiseWriteDeps'],
    todoWriteDeps: {} as CapabilityDeps['todoWriteDeps'],
    workQueueDeps: {} as CapabilityDeps['workQueueDeps'],
    workQueuePersonDeps: {} as CapabilityDeps['workQueuePersonDeps'],
    meshDeps: {} as CapabilityDeps['meshDeps'],
    workClaimDeps: {} as CapabilityDeps['workClaimDeps'],
    programClaimDeps: {} as CapabilityDeps['programClaimDeps'],
    workGraphDeps: {} as CapabilityDeps['workGraphDeps'],
    auditDeps: {} as CapabilityDeps['auditDeps'],
    agentPauseDeps: {} as CapabilityDeps['agentPauseDeps'],
    approvalWithdrawDeps: {} as CapabilityDeps['approvalWithdrawDeps'],
    linkDeps: {} as CapabilityDeps['linkDeps'],
    templateDeps: {} as CapabilityDeps['templateDeps'],
    ...doors.placeholders,
    homeSkillTool: async () => undefined,
  };
  // Every service runs for the documentation projection, so the docs list every capability.
  deps.runningServices = () => new Set(CAPABILITY_SERVICES);
  return composeRegistry(domains, deps);
}
