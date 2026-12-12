/**
 * The MCP servers an agent folder has, as the capability the mount serves on
 * `GET /api/mcp-config` (DOR-4978): live from the runtime when it reports them,
 * else from the folder's `.mcp.json` for Claude Code, and none for any other
 * runtime.
 *
 * **Who may read it: anyone the hand route answered.** It asked nobody who was
 * calling: server names, types and statuses for a folder inside the directory
 * boundary, and it writes nothing. So it is an `observe` read with no area and
 * no MCP surface. Every refusal keeps the hand route's code and sentence: the
 * shared path refusals and the runtime reads' own (`runtime-read-refusals.ts`).
 *
 * The read runs on the computer side and is wired in by the composition layer
 * (`mcpConfigDeps`, `startup/steps/capability-wiring/mcp-config-reader.ts`), so
 * this front-door module imports no runtime code.
 *
 * @module services/core/runtime-doors/mcp-config-capability
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import { RUNTIME_READ_SENTENCES as SAYS } from './runtime-read-refusals.js';

/** One MCP server as the folder's runtime, or its `.mcp.json`, names it. */
const McpConfigServerSchema = z.object({
  name: z.string(),
  type: z.enum(['stdio', 'sse', 'http']),
  status: z
    .enum(['connected', 'failed', 'needs-auth', 'pending', 'disabled'])
    .optional()
    .describe('Left out when the list comes from `.mcp.json`.'),
  error: z.string().optional().describe('Why it failed, when it did.'),
  scope: z.string().optional().describe('Where it is set up, such as `project` or `user`.'),
});

/** One query value, or every value of a repeated key. */
const QueryValue = z.union([z.string(), z.array(z.string())]);

/** Whether a query value was sent at most once, and not empty. */
function onceOrAbsent(value: z.infer<typeof QueryValue> | undefined): value is string | undefined {
  return value === undefined || (typeof value === 'string' && value.length > 0);
}

/** What the read answers: the folder's MCP servers. */
export const McpConfigResponseSchema = z.object({ servers: z.array(McpConfigServerSchema) });

/** What the MCP config read reads. */
export interface McpConfigDeps {
  /** Whether a runtime by this name is registered. */
  readonly hasRuntime: (runtime: string) => boolean;
  /**
   * One folder's MCP servers, as the named runtime (or the default one) sees them.
   * Throws the boundary's own error for a folder DorkOS may not use.
   */
  readonly read: (
    path: string,
    runtime: string | undefined
  ) => Promise<z.infer<typeof McpConfigResponseSchema>>;
  /**
   * The refusal for a folder the boundary turned away, or `null` for any other failure.
   *
   * @param err - What {@link McpConfigDeps.read} threw.
   */
  readonly pathRefusal: (err: unknown) => CapabilityToolError | null;
}

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The MCP config read, on `/api/mcp-config` (DOR-4978). */
    mcpConfigDeps?: McpConfigDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function mcpConfigDepsOf(deps: CapabilityDeps): McpConfigDeps {
  if (!deps.mcpConfigDeps) throw new Error('The MCP config read is unavailable.');
  return deps.mcpConfigDeps;
}

/** `mcp.config`: the MCP servers one runtime has for an agent folder. */
export const mcpConfigCapability = defineCapability({
  id: 'mcp.config',
  title: 'List an agent folder’s MCP servers',
  description:
    'The MCP servers one runtime has for a folder: live from the runtime when it reports ' +
    'them, otherwise from the folder’s `.mcp.json` for Claude Code, and none for any other ' +
    'runtime. Names, types and statuses only; it changes nothing. `path` must be inside the ' +
    'folders DorkOS may use.',
  tier: 'observe',
  area: null,
  areaNote: 'reading which MCP servers a folder has, by name and status only',
  // Each field takes a repeated value too, so a missing, empty or repeated one is refused with
  // the hand route's own sentence rather than the mount's generic one.
  input: z.object({
    path: QueryValue.optional().describe('The agent folder, an absolute path. Send it once.'),
    runtime: QueryValue.optional().describe(
      'The runtime to ask, such as `claude-code`. The default runtime when left out.'
    ),
  }),
  output: McpConfigResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/mcp-config' } },
  httpErrors: {
    400: {
      description: '`invalid_request`: no `path`, a repeated value, or no runtime by that name.',
    },
    403: {
      description:
        '`outside_boundary` or `forbidden`: the folder is outside the ones DorkOS may use, ' +
        'or can’t be read.',
    },
  },
  invoke: async (deps, input) => {
    const { path, runtime } = input;
    if (!onceOrAbsent(runtime) || typeof path !== 'string' || path.length === 0) {
      throw new CapabilityToolError({ code: 'MCP_CONFIG_NO_PATH', error: SAYS.mcpConfigNoPath });
    }
    const reader = mcpConfigDepsOf(deps);
    if (runtime !== undefined && !reader.hasRuntime(runtime)) {
      throw new CapabilityToolError({ code: 'MCP_CONFIG_NO_SUCH_RUNTIME', error: SAYS.noRuntime });
    }
    try {
      return await reader.read(path, runtime);
    } catch (err) {
      const refusal = reader.pathRefusal(err);
      if (refusal) throw refusal;
      deps.logger.error('[mcp-config] GET / failed');
      throw new CapabilityToolError({
        code: 'MCP_CONFIG_READ_FAILED',
        error: SAYS.mcpConfigFailed,
      });
    }
  },
});

/** The MCP config read, served on `/api/mcp-config` by the mount. */
export const mcpConfigDomain: CapabilityDomain = {
  name: 'mcp',
  assertDeps: mcpConfigDepsOf,
  capabilities: [mcpConfigCapability],
};
