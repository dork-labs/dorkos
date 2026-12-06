/** Keep domain-owned API registration out of the large legacy path registry. */
import { registerAccountSigninOpenApi } from '../../health/account-signin-openapi.js';
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { registerFileSaveRecoveryOpenApi } from '../../canvas/doc-channel/writes/file-save-recovery/openapi.js';
import { registerDocRouteControlsOpenApi } from '../../canvas/doc-channel/route-controls/openapi.js';
import {
  registerConnectorAccessibleOpenApi,
  registerConnectorEventOpenApi,
} from '../../connectors/events/openapi.js';
import { registerConnectorSpendingOpenApi } from '../../connectors/spending/openapi.js';
import { registerSessionContinueOpenApi } from '../../session/fleet/continue-openapi.js';
import { registerSessionLocationsOpenApi } from '../../session/resolution/session-locations-openapi.js';
import { registerProjectsOpenApi } from '../../projects/projects-openapi.js';
import { registerAccountEligibilityOpenApi } from '../usage/account-eligibility-openapi.js';
import { registerOnboardingOpenApi } from '../onboarding/onboarding-openapi.js';
import { registerComputerOpenApi } from '../../computers/computer-openapi.js';
import { registerBrowserScanOpenApi } from '../../browser/profile-scan-openapi.js';
import { registerDiscoveryScanOpenApi } from './discovery-scan-openapi.js';
import { registerLocalBrowserOpenApi } from '../../session/local-browser/openapi.js';
import { registerBrowserViewerOpenApi } from './browser-viewers-openapi.js';
import { registerSessionHandRoutesOpenApi } from './host/session-hand-routes-openapi.js';
import { registerFileBytesOpenApi } from './host/file-bytes-openapi.js';
import { registerTerminalOpenApi } from './host/terminal-openapi.js';
import { registerDocEventsOpenApi } from './host/doc-events-openapi.js';
import { registerConnectorHoldsOpenApi } from '../../connectors/execution/holds-openapi.js';
import { registerRelayAdapterOpenApi } from './relay-adapters.js';
import { registerHostSettingsOpenApi } from './host/host-settings-openapi.js';
import { registerSignInStepsOpenApi } from './host/sign-in-steps-openapi.js';
import { registerConnectorExclusionsOpenApi } from '../../connectors/access/exclusions-openapi.js';
import {
  registerHubComputerStreamOpenApi,
  registerHubComputersOpenApi,
} from '../hub-relay/hub-computers-openapi.js';
import { registerHubLinkOpenApi } from '../hub-relay/hub-link-openapi.js';
import { registerSessionRelayOpenApi } from '../session-relay/session-relay-openapi.js';
import { registerDirectChatOpenApi } from '../../rooms/direct-chat/direct-chat-openapi.js';
import { registerDocLinksOpenApi } from '../../docs/links/doc-links-openapi.js';
import { registerDevicesOpenApi } from '../auth/sessions/devices-openapi.js';
import { registerTelemetryCardOpenApi } from './telemetry-card-openapi.js';
import { registerOwnerFactorsOpenApi } from '../auth/factors/owner-factors-openapi.js';
import { registerCommunityRoomsOpenApi } from './communities/rooms-openapi.js';
import { registerCommunityAgentsOpenApi } from './communities/agents-openapi.js';
import { registerCommunityConnectionsOpenApi } from './communities/connections-openapi.js';
import { registerExtensionForwardOpenApi } from './extensions/forward-openapi.js';
import { registerExtensionSettingsOpenApi } from './extensions/extension-settings-openapi.js';
import { registerExtensionAppOpenApi } from './extensions/extension-app-openapi.js';
import { registerExtensionRoomsOpenApi } from './extensions/extension-rooms-openapi.js';
import { registerRelayTracesOpenApi } from './relay/relay-traces-openapi.js';
import { registerCloudOpenApi } from './host/cloud-openapi.js';
import { registerDebugOpenApi } from './host/debug-openapi.js';
import { registerAdminSystemOpenApi } from './host/admin-system-openapi.js';
import { registerProblemOpenApi } from './problem-openapi.js';
import { registerEventsOpenApi } from './events-openapi.js';
import { registerServedStreamsOpenApi } from './served-streams-openapi.js';
import { RelayedSessionStreamFrameSchema } from './stream-frames-openapi.js';
import { registerAgentsOpenApi } from './agents-openapi.js';
import { registerMeshAgentsOpenApi } from './mesh-agents-openapi.js';
import { registerRuntimesOpenApi } from './runtimes-openapi.js';
import { registerFeedbackOpenApi } from './feedback-openapi.js';
import { registerConnectorAgentRequestsOpenApi } from './connector-agent-requests-openapi.js';

// The chat and room stream frames, for the hand registry's two stream routes.
export { RoomStreamFrameSchema, SessionStreamFrameSchema } from './stream-frames-openapi.js';

/** Register independent domain paths in their existing order. */
export function registerDomainOpenApi(registry: OpenAPIRegistry): void {
  registerProblemOpenApi(registry);
  registerConnectorEventOpenApi(registry);
  registerConnectorAccessibleOpenApi(registry);
  registerConnectorSpendingOpenApi(registry);
  registerSessionContinueOpenApi(registry);
  registerSessionLocationsOpenApi(registry);
  registerProjectsOpenApi(registry);
  registerAccountEligibilityOpenApi(registry);
  registerOnboardingOpenApi(registry);
  registerComputerOpenApi(registry);
  // The file save itself (`PUT /api/files/content`) is the `files.save` capability (DOR-4978).
  registerFileSaveRecoveryOpenApi(registry);
  registerDocRouteControlsOpenApi(registry);
  registerConnectorHoldsOpenApi(registry);
  registerRelayAdapterOpenApi(registry);
  registerConnectorExclusionsOpenApi(registry);
  registerLocalBrowserOpenApi(registry);
  registerBrowserViewerOpenApi(registry);
  registerSessionHandRoutesOpenApi(registry);
  registerFileBytesOpenApi(registry);
  registerTerminalOpenApi(registry);
  registerDocEventsOpenApi(registry);
  registerBrowserScanOpenApi(registry);
  registerDiscoveryScanOpenApi(registry);
  registerHubComputersOpenApi(registry);
  registerHubLinkOpenApi(registry);
  registerSessionRelayOpenApi(registry);
  registerDirectChatOpenApi(registry);
  registerDocLinksOpenApi(registry);
  registerDevicesOpenApi(registry);
  registerTelemetryCardOpenApi(registry);
  registerOwnerFactorsOpenApi(registry);
  registerAccountSigninOpenApi(registry);
  registerCommunityRoomsOpenApi(registry);
  registerCommunityAgentsOpenApi(registry);
  registerCommunityConnectionsOpenApi(registry);
  registerExtensionForwardOpenApi(registry);
  registerExtensionSettingsOpenApi(registry);
  registerExtensionAppOpenApi(registry);
  registerExtensionRoomsOpenApi(registry);
  registerRelayTracesOpenApi(registry);
  registerCloudOpenApi(registry);
  registerDebugOpenApi(registry);
  registerAdminSystemOpenApi(registry);
  registerEventsOpenApi(registry);
  // B12 of DOR-4978: hand routes described as they answer today.
  registerAgentsOpenApi(registry);
  registerMeshAgentsOpenApi(registry);
  registerRuntimesOpenApi(registry);
  registerFeedbackOpenApi(registry);
  registerConnectorAgentRequestsOpenApi(registry);
}

/**
 * Register the event streams whose frames reuse the chat stream's components.
 * Call it after the chat's own stream is registered: a component takes the form
 * of the first operation that uses it, so the chat stream's form stands.
 *
 * @param registry - The server's OpenAPI registry.
 */
function registerStreamOpenApi(registry: OpenAPIRegistry): void {
  registerHubComputerStreamOpenApi(registry, RelayedSessionStreamFrameSchema);
  registerServedStreamsOpenApi(registry);
}

/**
 * Register what must come after the legacy registry and the capabilities: the
 * event streams ({@link registerStreamOpenApi}), then the domain paths that
 * reuse schemas those first describe. A component takes the form of the first
 * operation that uses it, so theirs stands.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerLateDomainOpenApi(registry: OpenAPIRegistry): void {
  registerStreamOpenApi(registry);
  registerHostSettingsOpenApi(registry);
  registerSignInStepsOpenApi(registry);
}
