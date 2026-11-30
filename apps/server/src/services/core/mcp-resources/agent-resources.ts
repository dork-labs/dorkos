/**
 * Registers the `dorkos://agents` and `dorkos://agents/{id}` MCP resources
 * against a live `McpServer` instance: the external `/mcp` server and the
 * in-session `dorkos` tool server alike (see `index.ts` in this directory).
 *
 * Reuses `MeshCore` and the reader rule of the `mesh_list`/`mesh_inspect` MCP
 * tools, so these resources add a read surface, not new data: an agent reading
 * ANOTHER agent gets no persona, conventions, permissions, MCP servers,
 * workspace or folder (DOR-5300, the registry's `forReader`, handed in through
 * `coreReach`). The person, and an agent reading itself, get the whole manifest.
 *
 * @module services/core/mcp-resources/agent-resources
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { AgentManifestSchema } from '@dorkos/shared/mesh-schemas';
import type { AgentToolDeps } from '../agent-tool-kit/agent-tool-kit.js';
import type { PageCaller } from '../../../lib/paging/caller-reader-key.js';
import {
  firstVar,
  jsonResourceContents,
  resourceNotFound,
  resourceUnavailable,
} from './resource-helpers.js';

/**
 * `dorkos://agents` list payload — the plain manifest list.
 *
 * The `mesh_list` TOOL additionally decorates each entry with `relaySubject`,
 * because a tool call is where an agent picks who to message next and needs the
 * address (DOR-1337). A resource read is a state snapshot with no send to set
 * up, so this stays the bare manifest.
 */
const AgentListResourceSchema = z.object({
  agents: z.array(AgentManifestSchema),
  count: z.number(),
});

/** Guard that returns the injected `MeshCore` or throws a clear "not available" error. */
function requireMeshCore(deps: AgentToolDeps): NonNullable<AgentToolDeps['meshCore']> {
  if (!deps.meshCore) {
    resourceUnavailable('The agent directory is off, so agent resources are unavailable.');
  }
  return deps.meshCore;
}

/**
 * What `caller` may read of each agent, by the registry's own rule. An agent
 * asking with no reader wired is refused: unwired never answers whole.
 */
async function readerFor(
  deps: AgentToolDeps,
  mesh: NonNullable<AgentToolDeps['meshCore']>,
  caller: PageCaller
): Promise<<T extends { id?: string }>(agent: T) => T> {
  if (!caller.identity && caller.agentIdentityPresented !== true) return (agent) => agent;
  if (!deps.coreReach) resourceUnavailable('The agent directory has no reader wired.');
  return deps.coreReach.forReader({ meshCore: mesh }, caller);
}

/**
 * Register `dorkos://agents` and `dorkos://agents/{id}` against `server`.
 *
 * @param server - The `McpServer` instance to register resources against.
 * @param deps - Shared MCP tool dependencies.
 * @param caller - Who reads through this server: the session's agent in-session,
 *   the request's caller on `/mcp`; the person when absent.
 */
export function registerAgentResources(
  server: McpServer,
  deps: AgentToolDeps,
  caller: PageCaller = {}
): void {
  server.registerResource(
    'agents',
    'dorkos://agents',
    {
      title: 'Agents',
      description:
        'Every agent in the agent directory, as mesh_list returns them: another agent’s private fields left out.',
      mimeType: 'application/json',
    },
    async () => {
      const mesh = requireMeshCore(deps);
      const readable = await readerFor(deps, mesh, caller);
      const all = mesh.list();
      // Parsed before it is filtered: parsing after would fill a left-out
      // field back in with its default.
      const { agents, count } = AgentListResourceSchema.parse({ agents: all, count: all.length });
      return jsonResourceContents('dorkos://agents', { agents: agents.map(readable), count });
    }
  );

  server.registerResource(
    'agent',
    // `list: undefined` — `dorkos://agents` above already enumerates every
    // valid id; see the identical rationale on the session template.
    new ResourceTemplate('dorkos://agents/{id}', { list: undefined }),
    {
      title: 'Agent',
      description:
        'One agent manifest (.dork/agent.json) by agent ULID; another agent’s private fields left out.',
      mimeType: 'application/json',
    },
    async (uri, { id }) => {
      const mesh = requireMeshCore(deps);
      const agentId = firstVar(id);
      const agent = mesh.get(agentId);
      if (!agent) resourceNotFound(`Agent not found: ${agentId}`);
      const readable = await readerFor(deps, mesh, caller);
      return jsonResourceContents(uri.toString(), readable(AgentManifestSchema.parse(agent)));
    }
  );
}
