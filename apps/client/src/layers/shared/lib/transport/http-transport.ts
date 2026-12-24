/**
 * HTTP Transport — implements the Transport interface for standalone web clients.
 *
 * All domain methods are produced by dedicated factory modules and composed here
 * via `Object.assign`. Declaration merging (`interface HttpTransport extends ...`)
 * makes the full method surface visible to TypeScript without verbose `declare` blocks.
 *
 * @module shared/lib/transport/http-transport
 */
import type { HistoryMessage } from '@dorkos/shared/types';
import type { Transport } from '@dorkos/shared/transport';
import { resolveStableClientId } from './client-id';
import { createComputerMethods } from './computer-methods';
import { createLocalBrowserMethods } from './local-browser-methods';
import { createTasksMethods } from './task-methods';
import { createRelayMethods } from './relay-methods';
import { createMeshMethods } from './mesh-methods';
import { createSessionMethods } from './session-methods';
import { createSessionStreamMethods } from './session-stream-methods';
import { createSystemMethods } from './system-methods';
import { createShellCheckMethods } from './shell-check-methods';
import { createTelemetryCardMethods } from './telemetry-card-methods';
import { createTelemetryDestinationMethods } from './telemetry-destination-methods';
import { createTelemetryForgetMethods } from './telemetry-forget-methods';
import { createTelemetryAccountLinkMethods } from './telemetry-account-link-methods';
import { createLoadGateMethods } from './load-gate-methods';
import { createWakeMethods } from './wake-methods';
import { createQueuedChatMethods } from './queued-chat-methods';
import { createConnectorSpendingMethods } from './connector-spending-methods';
import { createConnectorWritesBackMethods } from './connector-writes-back-methods';
import { createConnectorAgentAllowanceMethods } from './connector-agent-allowance-methods';
import { createRemoteAccessMethods } from './remote-access-methods';
import { createMarketplaceMethods } from './marketplace-methods';
import { createHarnessMethods } from './harness-methods';
import { createShapeMethods } from './shape-methods';
import { createWorkspaceMethods } from './workspace-methods';
import { createProjectMethods } from './project-methods';
import { createRoomMethods } from './room-methods';
import { createSessionCanvasMethods } from './session-canvas-methods';
import { createCanvasDocMethods } from './canvas-doc-methods';
import { createReadCursorMethods } from './read-cursor-methods';
import { createCloudMethods } from './cloud-methods';
import { createCommunityMethods } from './community-methods';
import { createRemoteCommunityMethods } from './remote-community-methods';
import { createTerminalMethods } from './terminal-methods';
import { createFeedbackMethods } from './feedback-methods';
import { createApprovalMethods } from './approval-methods';
import { createPermissionMethods } from './permission-methods';
import { createInstructionsMethods } from './instructions-methods';
import { createTodoPromiseMethods } from './todo-promise-methods';
import { createTodoMethods } from './todo-methods';
import { createGlobalMcpMethods } from './global-mcp-methods';
import { createPageMethods } from './page-methods';
import { createProgramMethods } from './program-methods';
import { createSendPolicyMethods } from './send-policy-methods';
import { createWorkQueueMethods } from './work-queue-methods';
import { createHeartbeatMethods } from './heartbeat-methods';
import { createNotificationMethods } from './notification-methods';
import { createPushMethods } from './push-methods';
import { createConnectorMethods } from './connector-methods';
import { createMcpMethods } from './mcp-methods';
import { createTeamMethods } from './team-methods';
import { createProfileMethods } from './profile-methods';
import { createOnboardingMethods } from './onboarding-methods';
import { createSearchMethods } from './search-methods';
import { createAccountMethods } from './account-methods';
import { createAuditMethods } from './audit-methods';
import { createUsageMethods } from './usage-methods';
import { createHubMethods } from './hub-methods';
import { createDeviceMethods } from './device-methods';
import { createSignInLandingMethods } from './sign-in-landing-methods';
import { createDocLinkMethods } from './doc-link-methods';
import { createDorkLinkMethods } from './dork-link-methods';
import { createFrameBridgeMethods } from './frame-bridge-methods';
import { createMiniAppAccessMethods } from './mini-app-access-methods';
import { createExtensionRestartMethods } from './extension-restart-methods';
import { createBackupsMethods } from './backups-methods';
import { createWorkGraphMethods } from './work-graph-methods';
import { createMemoryTidyMethods } from './memory-tidy-methods';

// ---------------------------------------------------------------------------
// Declaration merging
//
// Merging the factory return types into the class interface is the idiomatic
// TypeScript pattern for mixin / composition classes. Each factory's return type
// is structurally checked against the Transport interface at compile time, so
// missing or mismatched methods surface as errors in the factory file — not here.
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface HttpTransport
  extends
    ReturnType<typeof createComputerMethods>,
    ReturnType<typeof createLocalBrowserMethods>,
    ReturnType<typeof createTasksMethods>,
    ReturnType<typeof createRelayMethods>,
    ReturnType<typeof createMeshMethods>,
    ReturnType<typeof createSessionMethods>,
    ReturnType<typeof createSessionStreamMethods>,
    ReturnType<typeof createSystemMethods>,
    ReturnType<typeof createShellCheckMethods>,
    ReturnType<typeof createTelemetryCardMethods>,
    ReturnType<typeof createTelemetryDestinationMethods>,
    ReturnType<typeof createTelemetryForgetMethods>,
    ReturnType<typeof createTelemetryAccountLinkMethods>,
    ReturnType<typeof createLoadGateMethods>,
    ReturnType<typeof createWakeMethods>,
    ReturnType<typeof createQueuedChatMethods>,
    ReturnType<typeof createConnectorSpendingMethods>,
    ReturnType<typeof createConnectorWritesBackMethods>,
    ReturnType<typeof createConnectorAgentAllowanceMethods>,
    ReturnType<typeof createRemoteAccessMethods>,
    ReturnType<typeof createMarketplaceMethods>,
    ReturnType<typeof createHarnessMethods>,
    ReturnType<typeof createShapeMethods>,
    ReturnType<typeof createWorkspaceMethods>,
    ReturnType<typeof createProjectMethods>,
    ReturnType<typeof createRoomMethods>,
    ReturnType<typeof createSessionCanvasMethods>,
    ReturnType<typeof createCanvasDocMethods>,
    ReturnType<typeof createReadCursorMethods>,
    ReturnType<typeof createCloudMethods>,
    ReturnType<typeof createCommunityMethods>,
    ReturnType<typeof createRemoteCommunityMethods>,
    ReturnType<typeof createTerminalMethods>,
    ReturnType<typeof createFeedbackMethods>,
    ReturnType<typeof createApprovalMethods>,
    ReturnType<typeof createPermissionMethods>,
    ReturnType<typeof createInstructionsMethods>,
    ReturnType<typeof createTodoPromiseMethods>,
    ReturnType<typeof createTodoMethods>,
    ReturnType<typeof createGlobalMcpMethods>,
    ReturnType<typeof createProgramMethods>,
    ReturnType<typeof createSendPolicyMethods>,
    ReturnType<typeof createPageMethods>,
    ReturnType<typeof createWorkQueueMethods>,
    ReturnType<typeof createHeartbeatMethods>,
    ReturnType<typeof createNotificationMethods>,
    ReturnType<typeof createPushMethods>,
    ReturnType<typeof createConnectorMethods>,
    ReturnType<typeof createMcpMethods>,
    ReturnType<typeof createTeamMethods>,
    ReturnType<typeof createProfileMethods>,
    ReturnType<typeof createOnboardingMethods>,
    ReturnType<typeof createSearchMethods>,
    ReturnType<typeof createAccountMethods>,
    ReturnType<typeof createAuditMethods>,
    ReturnType<typeof createUsageMethods>,
    ReturnType<typeof createHubMethods>,
    ReturnType<typeof createDeviceMethods>,
    ReturnType<typeof createSignInLandingMethods>,
    ReturnType<typeof createDocLinkMethods>,
    ReturnType<typeof createDorkLinkMethods>,
    ReturnType<typeof createFrameBridgeMethods>,
    ReturnType<typeof createMiniAppAccessMethods>,
    ReturnType<typeof createExtensionRestartMethods>,
    ReturnType<typeof createBackupsMethods>,
    ReturnType<typeof createWorkGraphMethods>,
    ReturnType<typeof createMemoryTidyMethods> {}

// ---------------------------------------------------------------------------
// Class
// ---------------------------------------------------------------------------

/** HTTP implementation of the Transport interface for standalone web clients. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class HttpTransport implements Transport {
  readonly clientId: string;
  private readonly etagCache = new Map<string, string>();
  private readonly messageCache = new Map<string, { messages: HistoryMessage[] }>();

  constructor(private readonly baseUrl: string) {
    this.clientId = resolveStableClientId();
    Object.assign(
      this,
      createComputerMethods(baseUrl, () => this.clientId),
      createLocalBrowserMethods(baseUrl, () => this.clientId),
      createTasksMethods(baseUrl),
      createRelayMethods(baseUrl, () => this.clientId),
      createMeshMethods(baseUrl),
      createSessionMethods(baseUrl, () => this.clientId, this.etagCache, this.messageCache),
      createSessionStreamMethods(baseUrl, this),
      createSystemMethods(baseUrl),
      createShellCheckMethods(baseUrl),
      createTelemetryCardMethods(baseUrl),
      createTelemetryDestinationMethods(baseUrl),
      createTelemetryForgetMethods(baseUrl),
      createTelemetryAccountLinkMethods(baseUrl),
      createLoadGateMethods(baseUrl),
      createWakeMethods(baseUrl),
      createQueuedChatMethods(baseUrl, () => this.clientId),
      createConnectorSpendingMethods(baseUrl),
      createConnectorWritesBackMethods(baseUrl),
      createConnectorAgentAllowanceMethods(baseUrl),
      createRemoteAccessMethods(baseUrl),
      createMarketplaceMethods(baseUrl),
      createHarnessMethods(baseUrl),
      createShapeMethods(baseUrl),
      createWorkspaceMethods(baseUrl),
      createProjectMethods(baseUrl),
      createRoomMethods(baseUrl),
      createSessionCanvasMethods(baseUrl),
      createCanvasDocMethods(baseUrl),
      createReadCursorMethods(baseUrl),
      createCloudMethods(baseUrl),
      createCommunityMethods(baseUrl),
      createRemoteCommunityMethods(baseUrl),
      createTerminalMethods(baseUrl),
      createFeedbackMethods(baseUrl),
      createApprovalMethods(baseUrl),
      createPermissionMethods(baseUrl),
      createInstructionsMethods(baseUrl),
      createTodoPromiseMethods(baseUrl),
      createTodoMethods(baseUrl),
      createGlobalMcpMethods(baseUrl),
      createProgramMethods(baseUrl),
      createSendPolicyMethods(baseUrl),
      createPageMethods(baseUrl),
      createWorkQueueMethods(baseUrl),
      createHeartbeatMethods(baseUrl),
      createNotificationMethods(baseUrl),
      createPushMethods(baseUrl),
      createConnectorMethods(baseUrl),
      createMcpMethods(baseUrl),
      createTeamMethods(baseUrl),
      createProfileMethods(baseUrl),
      createOnboardingMethods(baseUrl),
      createSearchMethods(baseUrl),
      createAccountMethods(baseUrl),
      createAuditMethods(baseUrl),
      createUsageMethods(baseUrl),
      createHubMethods(baseUrl),
      createDeviceMethods(baseUrl),
      createSignInLandingMethods(baseUrl),
      createDocLinkMethods(baseUrl),
      createDorkLinkMethods(baseUrl),
      createFrameBridgeMethods(baseUrl),
      createMiniAppAccessMethods(baseUrl),
      createExtensionRestartMethods(baseUrl),
      createBackupsMethods(baseUrl),
      createWorkGraphMethods(baseUrl),
      createMemoryTidyMethods(baseUrl)
    );
  }
}
