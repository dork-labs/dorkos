/**
 * The embedded browser's two questions, on the capability mount (DOR-4978):
 * whether a loopback port has a server on it (`POST /api/workbench/port-checks`)
 * and whether DorkOS added its frame scripts to a page it served
 * (`POST /api/workbench/bridge`, DOR-3131).
 *
 * **The port check.** The embedded browser asks before framing a dev server, so
 * a port with nothing on it becomes a sentence a person can act on instead of a
 * blank frame.
 *
 * Loopback-pinned: the body carries a port and nothing else, so there is no
 * host to point elsewhere. A hub's ports are not the person's, and an agent
 * computer's are nobody's to look at, so neither says (`409 conflict`, the
 * hand route's sentence). Anyone the session gate let in may ask, as on the
 * hand route, a network sign-in included (`handler-rules`, with no rule of its
 * own, `http/hand-routes/network-reach.baseline.json`). No MCP surface.
 *
 * **The frame scripts.** The canvas asks after the frame's `load`, because
 * neither a frame's response headers nor a cross-origin preview's are readable
 * from the page that framed it. It names a file the way `/sign` does, so a path
 * outside the chat's folder names nothing and answers `unknown`. Anyone the
 * session gate let in may ask, a network sign-in included, on the same terms as
 * the port check. An agent on an agent computer may not, on either door: the
 * page is the hub's to preview.
 *
 * Both answers come from the computer side (`workbenchDoorDeps`,
 * `routes/workbench-serve.ts`) and are wired in by the composition layer, so
 * this front-door module imports no workbench code.
 *
 * @module services/core/runtime-doors/port-check-capability
 */
import { z } from 'zod';
import {
  WorkbenchBridgeStatusRequestSchema,
  WorkbenchBridgeStatusResponseSchema,
  WorkbenchProbeRequestSchema,
  WorkbenchProbeResponseSchema,
  type WorkbenchBridgeStatusRequest,
  type WorkbenchBridgeStatusResponse,
} from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';

/** What the port check and the frame scripts' answer read. */
export interface PortCheckDeps {
  /** Whether something on this computer accepts a connection on a loopback port. */
  readonly probe: (port: number) => Promise<boolean>;
  /** Whether this server is a person's own computer, not a hub or an agent computer. */
  readonly personalComputer: () => boolean;
  /** Whether DorkOS added its frame scripts the last time it served a page, and why not. */
  readonly frameScripts: (
    page: WorkbenchBridgeStatusRequest
  ) => Promise<WorkbenchBridgeStatusResponse>;
}

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The embedded browser's port check and frame-scripts answer, on `/api/workbench` (DOR-4978). */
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
const NO_DEV_SERVERS_HERE = 'This computer doesn’t look for dev servers.';

/** The port check's tool codes, with the hand route's problem code and sentence. */
export const PORT_CHECK_TOOL_REFUSALS = {
  WORKBENCH_NO_DEV_SERVERS: { code: 'conflict', detail: NO_DEV_SERVERS_HERE },
} as const;

/** `workbench.check_port`: whether something listens on a loopback port. */
const checkPortCapability = defineCapability({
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

/**
 * The object a page is described as in the API document, which projects an object. The union
 * before it is the hand route's own check, so this only describes.
 */
const FramedPageShape = z.object({
  kind: z.enum(['serve', 'proxy']).describe('`serve` for a file, `proxy` for a dev server page.'),
  path: z.string().describe('The file, or the path the frame opened on the dev server.'),
  cwd: z.string().optional().describe('For `serve`: the folder the file is in.'),
  port: z
    .number()
    .int()
    .optional()
    .describe('For `proxy`: the dev server’s own port (1 to 65535).'),
}) as unknown as z.ZodType<WorkbenchBridgeStatusRequest, WorkbenchBridgeStatusRequest>;

/** `workbench.check_frame_scripts`: whether a framed page has DorkOS's scripts. */
const checkFrameScriptsCapability = defineCapability({
  id: 'workbench.check_frame_scripts',
  title: 'Why a framed page has no DorkOS scripts',
  description:
    'Reports whether DorkOS added its frame scripts (the page channel and the DevTools ' +
    'shim) the last time it served this page into the embedded browser, and the stable ' +
    'reason when it did not. Names a file under a `cwd` the way the sign route does, or a ' +
    'path on a dev server port. `unknown` when DorkOS has not served that page as HTML.',
  tier: 'act',
  area: null,
  areaNote: 'what DorkOS recorded about one page it served, which opens nothing',
  input: WorkbenchBridgeStatusRequestSchema.pipe(FramedPageShape),
  output: WorkbenchBridgeStatusResponseSchema,
  surfaces: { http: { method: 'post', path: '/api/workbench/bridge' } },
  network: 'handler-rules',
  invoke: (deps, page) => portCheckDepsOf(deps).frameScripts(page),
});

/** The embedded browser's questions, on `/api/workbench` on every server. */
export const workbenchPortCheckDomain: CapabilityDomain = {
  name: 'workbench',
  assertDeps: portCheckDepsOf,
  capabilities: [checkPortCapability, checkFrameScriptsCapability],
};
