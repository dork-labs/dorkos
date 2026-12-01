/**
 * The two lists of the MCP servers a person adds for every agent, as the
 * capability mount serves them on `/api/mcp-servers` (DOR-4978): every server,
 * and who may use one server without asking.
 *
 * | Capability                 | Path                                  |
 * | -------------------------- | ------------------------------------- |
 * | `mcp.list_global_servers`  | `GET /api/mcp-servers`                |
 * | `mcp.list_global_allows`   | `GET /api/mcp-servers/{name}/allows`  |
 *
 * ## Who may read them: the hand routes' readers
 *
 * A person, never an agent and never a program holding a key, as on the hand
 * routes. Both declare it (`http.audience: 'person'`), so the mount refuses an
 * agent before the handler runs and no agent is offered them. The handler still
 * asks the mount's one answer, `context.request.clearsAgentBar` (the same
 * `clearsTheAgentBar` the hand routes ran), before it reads anything, and
 * refuses with the hand routes' code and sentence. No permission area and no
 * MCP surface. Secret values never come back out: every server is a view that
 * carries a secret's name and nothing else.
 *
 * @module services/mesh/global-mcp/global-mcp-read-capabilities
 */
import { z } from 'zod';
import {
  GlobalMcpServerListSchema,
  GlobalMcpStandingAllowListSchema,
} from '@dorkos/shared/global-mcp-schemas';

import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { readServerStandingAllows } from './global-mcp-standing-allows.js';
import { globalMcpDepsOf } from './global-mcp-capability-support.js';
import { GLOBAL_MCP_READ_PERSON_ONLY, NO_SUCH_SERVER } from './global-mcp-refusals.js';

/**
 * Refuse anyone but a person, before anything is read, in the hand routes' words.
 *
 * @param context - Who calls, as the mount worked it out.
 */
function refuseUnlessPerson(context: CapabilityHandlerContext): void {
  if (context.request?.clearsAgentBar === true) return;
  throw new CapabilityToolError({
    code: 'GLOBAL_MCP_READ_PERSON_ONLY',
    error: GLOBAL_MCP_READ_PERSON_ONLY,
  });
}

/** Why no agent reads these, for the catalog. */
const READ_NOTE = 'a person’s MCP servers for every agent; agents read their own with mcp.*';

/** The person-only refusal both lists document. */
const PERSON_ONLY = {
  403: { description: '`person_only`: an agent or a program holding a key.' },
} as const;

/** `mcp.list_global_servers`: every server a person added for every agent. */
export const listGlobalServersCapability = defineCapability({
  id: 'mcp.list_global_servers',
  title: 'List the MCP servers for every agent',
  description:
    'Every MCP server a person added for every agent, in the order they were added, with ' +
    'secrets by name only. Only a person: an agent or a program holding a key is refused.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  // A query the hand route ignored is ignored still.
  input: z.object({}),
  output: GlobalMcpServerListSchema,
  httpErrors: PERSON_ONLY,
  surfaces: { http: { method: 'get', path: '/api/mcp-servers', audience: 'person' } },
  invoke: async (deps, _input, context) => {
    refuseUnlessPerson(context);
    return { servers: globalMcpDepsOf(deps).store.list() };
  },
});

/** `mcp.list_global_allows`: the agents that use one server without asking. */
export const listGlobalAllowsCapability = defineCapability({
  id: 'mcp.list_global_allows',
  title: 'List who uses an MCP server without asking',
  description:
    'Each agent’s standing yes for one server for every agent: the rule, whether it covers ' +
    'every tool or one, and the settings file that holds it. Only a person: an agent or a ' +
    'program holding a key is refused.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: z.object({ name: z.string().describe('The server’s name.') }),
  output: GlobalMcpStandingAllowListSchema,
  httpErrors: {
    ...PERSON_ONLY,
    404: { description: '`not_found`: no server has that name.' },
  },
  surfaces: {
    http: { method: 'get', path: '/api/mcp-servers/{name}/allows', audience: 'person' },
  },
  invoke: async (deps, { name }, context) => {
    refuseUnlessPerson(context);
    const { store, agents } = globalMcpDepsOf(deps);
    if (!store.has(name)) {
      throw new CapabilityToolError({ code: 'GLOBAL_MCP_NOT_FOUND', error: NO_SUCH_SERVER });
    }
    return { allows: await readServerStandingAllows(store, name, agents()) };
  },
});
