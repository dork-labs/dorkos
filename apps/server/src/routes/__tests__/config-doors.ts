/**
 * The config doors as the app mounts them, for a route test: the capability mount's own paths
 * and `/invoke` for the default agent, the settings write (`config.update`) and the settings read
 * (`config.get`, DOR-4978), then the config hand routes. Imported at call time, so a test that resets modules gets the fresh
 * graph its router came from.
 *
 * @module routes/__tests__/config-doors
 */
import type { Hono } from 'hono';
import type { ApiEnv } from '../../http/api-chain.js';

/**
 * The groups to mount, in the app's order.
 *
 * @param configRouter - The config router, from the same module graph.
 */
export async function configGroups(configRouter: Hono<ApiEnv>) {
  const { noopLogger } = await import('@dorkos/shared/logger');
  const { createCapabilityHttpRoutes } = await import('../capability-http.js');
  const { createCapabilitiesInvokeRoutes } = await import('../capabilities-invoke.js');
  const { composeRegistry } = await import('../../services/core/capabilities/index.js');
  const { defaultAgentDomain } =
    await import('../../services/core/config/default-agent/default-agent-capability.js');
  const { configDoorDeps } = await import('../config.js');
  const registry = composeRegistry([defaultAgentDomain], {
    logger: noopLogger,
    defaultAgentDeps: configDoorDeps,
  });
  const capabilities = defaultAgentDomain.capabilities;
  return [
    { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/config', routes: configRouter },
  ];
}
