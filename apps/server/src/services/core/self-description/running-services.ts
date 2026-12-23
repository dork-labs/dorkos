/**
 * Which services run, as the composed registry reads a capability's `requires` (C9b).
 *
 * Split out of `dorkos-registry.ts` so the composition root stays under the line limit.
 *
 * @module services/core/self-description/running-services
 */
import type { CapabilityDeps } from '../capabilities/index.js';
import type { CapabilityService } from '../capabilities/declarations/requires.js';

/**
 * Which services run, read from the tool deps boot built (C9b): Relay while
 * its core was handed in (boot hands it in only once Relay has started), and
 * the chat-connection manager while one was, to the tools or the HTTP routes.
 * Absent counts as not running.
 *
 * @param deps - The registry's deps.
 * @returns The services running now.
 */
export function runningServicesOf(deps: CapabilityDeps): ReadonlySet<CapabilityService> {
  const toolDeps = deps.operatorDeps;
  const running = new Set<CapabilityService>();
  if (toolDeps?.relayCore) running.add('relay');
  // The HTTP routes' manager counts too (DOR-4978): it runs wherever they were mounted.
  if (toolDeps?.adapterManager || deps.relaySetupReadDeps) running.add('chat-connections');
  return running;
}
