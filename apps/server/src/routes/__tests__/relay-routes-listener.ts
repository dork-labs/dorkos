/**
 * The Relay routes on the real `/api` chain, for a test that hands them its
 * own fakes: mounted at `/api/relay` with the signed webhook's raw-bytes body
 * rule, as `http/hono-api.ts` mounts them, and, with a chat-connection manager,
 * the setup reads, connection removal and chat route removal the capability
 * mount serves beside them (DOR-4978).
 */
import type { RequestListener } from 'node:http';
import {
  honoGroupListener,
  type HonoGroupListenerOptions,
} from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { relaySetupReadDomain } from '../../services/relay/setup-reads/relay-setup-read-capabilities.js';
import { createRelayRoutes, type RelayRouteDeps } from '../relay.js';
import { relayWebhookBodyRule } from '../relay-webhooks.js';
import { connectionRemovedRecorder } from '../relay-adapters.js';
import { relayMessageAgentToolsDomain } from '../../services/relay/agent-tools/relay-message-capabilities.js';
import { createRelayToolReach } from '../../startup/agent-tool-reach/relay-tool-reach.js';

/**
 * A Node request listener serving the Relay routes behind the `/api` chain.
 *
 * @param deps - The bus and whatever else the test hands over.
 * @param options - Middleware between the chain and the routes, as a test
 *   that sets the caller needs.
 * @returns The listener.
 */
export function relayRoutesListener(
  deps: Omit<RelayRouteDeps, 'isRoomSession'> & Partial<Pick<RelayRouteDeps, 'isRoomSession'>>,
  options: Pick<HonoGroupListenerOptions, 'before'> = {}
): RequestListener {
  const { adapterManager, activity } = deps;
  return honoGroupListener(
    [
      ...(adapterManager
        ? [
            capabilityGroup(relaySetupReadDomain, {
              relaySetupReadDeps: { adapterManager },
              ...(activity ? { recordConnectionRemoved: connectionRemovedRecorder(activity) } : {}),
            }),
            // Removing a chat route is the `binding_delete` tool's HTTP door (DOR-4978).
            capabilityGroup(relayMessageAgentToolsDomain, {
              // The chat routes run, as wherever the hand route was mounted.
              runningServices: () => new Set(['chat-connections'] as const),
              operatorDeps: {
                adapterManager,
                // Read per call, as a test swaps the store in after mounting.
                get bindingStore() {
                  return adapterManager.getBindingStore();
                },
                get bindingRouter() {
                  return adapterManager.getBindingRouter();
                },
                relayReach: createRelayToolReach(),
                ...(activity ? { activityService: activity } : {}),
              } as never,
            }),
          ]
        : []),
      // No room conversations unless the test names some.
      { path: '/api/relay', routes: createRelayRoutes({ isRoomSession: () => false, ...deps }) },
    ],
    { ...options, bodyRules: [relayWebhookBodyRule] }
  );
}
