/**
 * The chat connection writes (`relay.test_connection`, `relay.add_connection`,
 * `relay.save_connection`, `relay.confirm_connection_settings`,
 * `relay.unconfirm_connection_settings`) on the capability mount, for a route test that hands
 * them its own fake manager: on their REST paths and on `/api/capabilities/{id}/invoke`, over one
 * registry, with the port boot builds (`routeDoorDeps`) and the owner's card for an agent's save
 * (DOR-4978).
 */
import { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import type { ApiEnv } from '../../http/api-chain.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { RELAY_CONNECTION_WRITES } from '../../services/relay/bus-doors/relay-connection-writes.js';
import type { ActivityService } from '../../services/record/activity/activity-service.js';
import type { AdapterManager } from '../../services/relay/adapter-manager.js';
import { routeDoorDeps } from '../../startup/steps/capability-wiring/route-door-deps.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import type { RelayRouteDeps } from '../relay.js';
import { saveAgentCard } from '../relay-adapter-setting-routes.js';

/**
 * The writes' group, mounted at the root as the app mounts it.
 *
 * @param adapterManager - The test's fake chat-connection manager.
 * @param activity - Where an add is recorded, if the test reads it.
 */
export function relayConnectionWritesGroup(
  adapterManager: unknown,
  activity?: ActivityService
): MountedGroup {
  const manager = adapterManager as AdapterManager;
  const relay = { adapterManager: manager, activity } as RelayRouteDeps;
  const capabilities = [...RELAY_CONNECTION_WRITES];
  const registry = composeRegistry([{ name: 'relay', capabilities }], {
    logger: noopLogger,
    relayConnectionWrites: routeDoorDeps({ relay }).relayConnectionWrites,
  });
  const ports = { agentCards: { 'relay.save_connection': saveAgentCard(manager) } };
  const routes = new Hono<ApiEnv>();
  routes.route('/', createCapabilityHttpRoutes({ registry: () => registry, capabilities, ports }));
  routes.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry, ports));
  return { path: '/', routes };
}
