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
import { isDorkosTool } from '../../services/runtimes/shared/tools/record-tool-use.js';
import { SessionLockManager } from '../../services/session/session-lock.js';

/** Every runtime DorkOS runs a turn on, each with its own spelling of DorkOS's tools. */
const DORKOS_RUNTIMES = ['claude-code', 'codex', 'opencode', 'doe'] as const;

/**
 * Whether a tool's name is DorkOS's in any runtime's spelling, in any case. A
 * computer names its own runtimes, so the check never trusts the one it names.
 *
 * @param name - The tool's name, as a computer reported it.
 * @internal Exported for testing.
 */
export function isDorkosToolAnywhere(name: string): boolean {
  const lower = name.toLowerCase();
  return DORKOS_RUNTIMES.some(
    (runtime) => isDorkosTool(runtime, name) || isDorkosTool(runtime, lower)
  );
}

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
    // A DorkOS tool on another computer crosses as `tools.call`, never as a native card (W14).
    isDorkosTool: isDorkosToolAnywhere,
  });
  runtimeRegistry.setForwardingResolver((type) => forwardingRuntimes.resolve(type));
  const read = readLinkedComputersChecked(input.dorkHome);
  if (!read.ok) return;
  for (const computer of read.rows) {
    if (computer.role === 'agent-computer') forwardingRuntimes.know(computer);
  }
}
