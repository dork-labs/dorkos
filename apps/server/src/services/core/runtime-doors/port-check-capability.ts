/**
 * Whether a loopback port has a server on it, as the capability the mount
 * serves on `POST /api/workbench/port-checks` (DOR-4978). The embedded browser
 * asks before framing a dev server, so a port with nothing on it becomes a
 * sentence a person can act on instead of a blank frame.
 *
 * Loopback-pinned: the body carries a port and nothing else, so there is no
 * host to point elsewhere. A hub's ports are not the person's, and an agent
 * computer's are nobody's to look at, so neither says (`409 conflict`, the
 * hand route's sentence). Anyone the session gate let in may ask, as on the
 * hand route, a network sign-in included (`handler-rules`, with no rule of its
 * own, `http/hand-routes/network-reach.baseline.json`). No MCP surface.
 *
 * The probe runs on the computer side and is wired in by the composition layer
 * (`portCheckDeps`), so this front-door module imports no workbench code.
 *
 * @module services/core/runtime-doors/port-check-capability
 */
import { WorkbenchProbeRequestSchema, WorkbenchProbeResponseSchema } from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';

/** What the port check reads. */
export interface PortCheckDeps {
  /** Whether something on this computer accepts a connection on a loopback port. */
  readonly probe: (port: number) => Promise<boolean>;
  /** Whether this server is a person's own computer, not a hub or an agent computer. */
  readonly personalComputer: () => boolean;
}

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The dev-server port check, on `/api/workbench/port-checks` (DOR-4978). */
    portCheckDeps?: PortCheckDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function portCheckDepsOf(deps: CapabilityDeps): PortCheckDeps {
  if (!deps.portCheckDeps) throw new Error('The port check is unavailable.');
  return deps.portCheckDeps;
}

/** The sentence a hub or an agent computer answers with, as the hand route said it. */
export const NO_DEV_SERVERS_HERE = 'This computer doesn’t look for dev servers.';

/** The port check's tool codes, with the hand route's problem code and sentence. */
export const PORT_CHECK_TOOL_REFUSALS = {
  WORKBENCH_NO_DEV_SERVERS: { code: 'conflict', detail: NO_DEV_SERVERS_HERE },
} as const;

/** `workbench.check_port`: whether something listens on a loopback port. */
export const checkPortCapability = defineCapability({
  id: 'workbench.check_port',
  title: 'Check a port for a dev server',
  description:
    'Whether a dev server on this computer answers on a loopback port (1 to 65535), before ' +
    'the embedded browser frames it. Only loopback: the body names a port, never a host. A ' +
    'hub or an agent computer answers 409, as it looks for no dev servers.',
  tier: 'act',
  area: null,
  areaNote: 'a yes or no about one port on this computer, which opens nothing',
  input: WorkbenchProbeRequestSchema,
  output: WorkbenchProbeResponseSchema,
  surfaces: { http: { method: 'post', path: '/api/workbench/port-checks' } },
  network: 'handler-rules',
  httpErrors: {
    409: { description: '`conflict`: a hub or an agent computer looks for no dev servers.' },
  },
  invoke: async (deps, { port }) => {
    const { probe, personalComputer } = portCheckDepsOf(deps);
    if (!personalComputer()) {
      throw new CapabilityToolError({
        code: 'WORKBENCH_NO_DEV_SERVERS',
        error: NO_DEV_SERVERS_HERE,
      });
    }
    return { listening: await probe(port) };
  },
});

/** The port check, on `/api/workbench/port-checks` on every server. */
export const workbenchPortCheckDomain: CapabilityDomain = {
  name: 'workbench',
  assertDeps: portCheckDepsOf,
  capabilities: [checkPortCapability],
};
