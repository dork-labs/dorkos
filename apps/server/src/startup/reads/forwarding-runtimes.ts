/**
 * The forwarding runtimes at boot (spec `space-computer-contract` §6.2, step
 * W8): hand them the registry's second slot, a lock book per runtime and the
 * chats' bindings, let the registry make one on demand for a bound chat, and
 * tell them every agent computer the home's records name.
 *
 * Only a home holds them: an agent computer reads nothing from another
 * computer, so it starts none.
 *
 * @module startup/reads/forwarding-runtimes
 */
import type { ServerRole } from '../../lib/server-role.js';
import {
  forwardingRuntimes,
  readLinkedComputersChecked,
} from '../../services/core/hub-relay/index.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { SessionLockManager } from '../../services/session/session-lock.js';

/**
 * Start the forwarding runtimes.
 *
 * @param input - The data folder and this server's role.
 */
export function startForwardingRuntimes(input: { dorkHome: string; role: ServerRole }): void {
  if (input.role === 'agent-computer') return;
  forwardingRuntimes.wire({
    register: (runtime) => runtimeRegistry.registerForwarding(runtime),
    unregister: (type) => runtimeRegistry.unregisterForwarding(type),
    locks: () => new SessionLockManager(),
    boundTo: (sessionId) =>
      runtimeRegistry.getSessionBindings([sessionId]).get(sessionId)?.runtime ?? null,
  });
  runtimeRegistry.setForwardingResolver((type) => forwardingRuntimes.resolve(type));
  const read = readLinkedComputersChecked(input.dorkHome);
  if (!read.ok) return;
  for (const computer of read.rows) {
    if (computer.role === 'agent-computer') forwardingRuntimes.know(computer);
  }
}
