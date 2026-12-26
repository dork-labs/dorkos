/**
 * The Relay routes on the real `/api` chain, for a test that hands them its
 * own fakes: mounted at `/api/relay`, as `http/hono-api.ts` mounts them, with Relay's message and connection
 * doors, and, with a chat-connection manager, the setup reads, connection removal, the
 * connection writes and the chat route writes the capability mount serves beside them (DOR-4978).
 */
import type { RequestListener } from 'node:http';
import {
  honoGroupListener,
  type HonoGroupListenerOptions,
} from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { relaySetupReadDomain } from '../../services/relay/setup-reads/relay-setup-read-capabilities.js';
import { createRelayRoutes, type RelayRouteDeps } from '../relay.js';
import {
  chatRouteChangedRecorder,
  chatRouteRemovedRecorder,
  connectionRemovedRecorder,
  routeDoorDeps,
} from '../../startup/steps/capability-wiring/route-door-deps.js';
import { saveAgentCard } from '../relay-adapter-setting-routes.js';
import { chatRouteAgentCard } from '../relay-binding-agent-card.js';
import { relayMessageAgentToolsDomain } from '../../services/relay/agent-tools/relay-message-capabilities.js';
import { RELAY_BUS_DOMAINS } from '../../services/relay/bus-doors/relay-bus-capabilities.js';
import { relayBusDepsFrom } from '../../services/relay/bus-doors/relay-bus-deps.js';
import { relayLabelSources } from '../../startup/steps/capability-wiring/relay-label-sources.js';
import { noopLogger } from '@dorkos/shared/logger';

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
  // Relay's message and connection doors, as boot composes them from the same deps (DOR-4978),
  // with the connection writes and the owner's card for an agent's save.
  const busDeps = {
    logger: noopLogger,
    ...relayBusDepsFrom(deps, relayLabelSources()),
    relayConnectionWrites: routeDoorDeps({ relay: { isRoomSession: () => false, ...deps } })
      .relayConnectionWrites,
  };
  const busPorts = adapterManager
    ? { agentCards: { 'relay.save_connection': saveAgentCard(adapterManager) } }
    : undefined;
  return honoGroupListener(
    [
      ...RELAY_BUS_DOMAINS.map((domain) => capabilityGroup(domain, busDeps, busPorts)),
      ...(adapterManager
        ? [
            capabilityGroup(
              relaySetupReadDomain,
              {
                relaySetupReadDeps: { adapterManager },
                ...(activity
                  ? {
                      recordConnectionRemoved: connectionRemovedRecorder(activity),
                      recordChatRouteChanged: chatRouteChangedRecorder(activity),
                    }
                  : {}),
              },
              // An agent's widening change goes on the owner's card, as boot wires it.
              {
                agentCards: {
                  'relay.widen_binding': chatRouteAgentCard(adapterManager, {
                    manager: adapterManager,
                    ...(activity ? { record: chatRouteChangedRecorder(activity) } : {}),
                  }),
                },
              }
            ),
            // Adding and removing a chat route are the `binding_create` and `binding_delete`
            // tools' HTTP doors (DOR-4978).
            capabilityGroup(relayMessageAgentToolsDomain, {
              // Chat connections run wherever these routes do, as boot's registry counts them.
              runningServices: () => new Set(['chat-connections'] as const),
              // The HTTP routes' own manager, as boot hands it in: the chat routes run.
              relaySetupReadDeps: { adapterManager },
              ...(activity
                ? {
                    recordChatRouteRemoved: chatRouteRemovedRecorder(activity),
                    recordChatRouteChanged: chatRouteChangedRecorder(activity),
                  }
                : {}),
            }),
          ]
        : []),
      // No room conversations unless the test names some.
      { path: '/api/relay', routes: createRelayRoutes({ isRoomSession: () => false, ...deps }) },
    ],
    options
  );
}
