/**
 * Closing an embedded terminal, as the capability the mount serves on
 * `DELETE /api/terminal/{id}` (DOR-4978): the explicit teardown a person's ×
 * on a terminal tab sends. Idempotent, as the hand route was: an id with no
 * terminal answers `204` too.
 *
 * Anyone the session gate let in may close one, as on the hand route (an agent
 * already has a shell here), now also through `dorkos call`. No MCP surface. A
 * network sign-in is still refused by the central network list before the mount
 * runs (`NETWORK_REFUSED_ROUTES`, `/api/terminal`). Opening one
 * (`POST /api/terminal`) stays a hand route, since it ties the terminal to the
 * sign-in that opened it (`routes/terminal.ts`).
 *
 * The terminals run on the computer side and are wired in by the composition
 * layer (`terminalCloseDeps`), so this front-door module imports no terminal code.
 *
 * @module services/core/runtime-doors/terminal-close-capability
 */
import { z } from 'zod';

import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';

/** What closing a terminal needs. */
export interface TerminalCloseDeps {
  /** Tear one terminal down; nothing happens for an id with none. */
  readonly destroy: (id: string) => void;
}

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Closing an embedded terminal, on `DELETE /api/terminal/{id}` (DOR-4978). */
    terminalCloseDeps?: TerminalCloseDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function terminalCloseDepsOf(deps: CapabilityDeps): TerminalCloseDeps {
  if (!deps.terminalCloseDeps) throw new Error('Closing a terminal is unavailable.');
  return deps.terminalCloseDeps;
}

/** `terminal.close`: close one embedded terminal by its id. */
export const closeTerminalCapability = defineCapability({
  id: 'terminal.close',
  title: 'Close a terminal',
  description:
    'Close one embedded terminal on this computer by its id, ending its shell. Closing one ' +
    'that is already gone answers the same.',
  tier: 'act',
  area: null,
  areaNote: 'closing a terminal on this computer, where an agent already has a shell',
  input: z.object({ id: z.string().describe('The terminal’s id, from opening it.') }),
  output: z.null(),
  surfaces: { http: { method: 'delete', path: '/api/terminal/{id}', success: 204 } },
  invoke: async (deps, { id }) => {
    terminalCloseDepsOf(deps).destroy(id);
    return null;
  },
});

/** Closing a terminal, on `/api/terminal` wherever the terminal runs. */
export const terminalCloseDomain: CapabilityDomain = {
  name: 'terminal',
  assertDeps: terminalCloseDepsOf,
  capabilities: [closeTerminalCapability],
};
