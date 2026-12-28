/**
 * Empty stand-ins for the services behind each capability, so `composeCapabilityRegistryForDocs`
 * (`dorkos-registry.ts`) can list every capability without starting any of them. Nothing calls
 * these: the documentation projection reads declarations only.
 *
 * @module services/core/self-description/docs-placeholder-deps
 */
import type { CapabilityDeps } from '../capabilities/index.js';

/** One empty stand-in per service a capability asks for. */
export const DOCS_PLACEHOLDER_DEPS = {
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
  terminalDoorDeps: {} as CapabilityDeps['terminalDoorDeps'],
  sessionLocationDeps: {} as CapabilityDeps['sessionLocationDeps'],
  profileDoorDeps: {} as CapabilityDeps['profileDoorDeps'],
  readStateDoorDeps: {} as CapabilityDeps['readStateDoorDeps'],
  canvasDocReadDeps: {} as CapabilityDeps['canvasDocReadDeps'],
  canvasDocWriteDeps: {} as CapabilityDeps['canvasDocWriteDeps'],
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
} satisfies Partial<CapabilityDeps>;
