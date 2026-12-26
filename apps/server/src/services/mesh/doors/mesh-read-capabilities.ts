/**
 * The agent registry's reads (`GET /api/mesh/*`) as capabilities the mount
 * serves (DOR-4978, ADR 261123-170830): the same paths, queries and bodies the
 * hand routes had.
 *
 * The roster, the registry's counts and the topology are open to agents, as
 * they were: the CLI an agent runs (`dorkos agent list`) reads them. What an agent reads about ANOTHER agent leaves out that
 * agent's instructions, permissions, MCP servers, workspace and folder
 * ({@link forReader}). The denied folders name folders on this computer, so
 * only a person reads them (`http.audience: 'person'`). The folder list and an
 * agent's reach answer in one list, as they did by hand (their paging waits on
 * A5). `GET /agents/paths` is not answered by one agent's `{id}` read: the
 * mount registers a fixed path before a `{id}` sibling.
 *
 * @module services/mesh/doors/mesh-read-capabilities
 */
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';
import {
  AgentHealthSchema,
  AgentListQuerySchema,
  AgentManifestSchema,
  AgentPathEntrySchema,
  DenialRecordSchema,
  MeshStatusSchema,
  TopologyViewSchema,
  type TopologyView,
} from '@dorkos/shared/mesh-schemas';
import type { MeshCore } from '@dorkos/mesh';

import { defineCapability, invalidCursor } from '../../core/capabilities/capability-definition.js';
import { agentRosterPage, assertAgentRosterCursor } from '../../../lib/paging/agent-roster-page.js';
import { keysetPage } from '../../../lib/paging/keyset-page.js';
import { callerReaderKey, type PageCaller } from '../../../lib/paging/caller-reader-key.js';
import { agentIsAsking, MESH_AGENT_PARAM, meshOf } from './mesh-capability-deps.js';
import { meshRefusal } from './mesh-refusals.js';
import { realFolder, withoutPrivateToTheAgent } from './agent-current-capability.js';

/**
 * One agent as this caller may read it: whole for a person and for the agent
 * itself, and for any other agent without the fields `agent.current` keeps
 * private ({@link withoutPrivateToTheAgent}). The one rule for every registry
 * read: the reads the mount serves here and the `mesh_*` agent tools (handed it
 * through `coreReach`).
 *
 * "Itself" is found by id, from the caller's folder as the file system names
 * it, so an agent reaching its home through a symlink still reads itself whole.
 *
 * @param mesh - The registry, for the folder each id lives in.
 * @param caller - Who is reading.
 */
export async function forReader(
  mesh: { meshCore: Pick<MeshCore, 'listWithPaths'> },
  caller: PageCaller
): Promise<<T extends { id?: string }>(agent: T) => T> {
  if (!agentIsAsking(caller)) return (agent) => agent;
  const ownId = await ownAgentId(mesh.meshCore, caller.identity?.agentPath);
  return <T extends { id?: string }>(agent: T): T =>
    ownId !== undefined && agent.id === ownId ? agent : (withoutPrivateToTheAgent(agent) as T);
}

/** The id of the agent living at `own`, compared as the file system names both folders. */
async function ownAgentId(
  meshCore: Pick<MeshCore, 'listWithPaths'>,
  own: string | undefined
): Promise<string | undefined> {
  if (own === undefined) return undefined;
  const rows = meshCore.listWithPaths();
  const exact = rows.find((row) => row.projectPath === own);
  if (exact) return exact.id;
  const real = await realFolder(own);
  for (const row of rows) {
    if (row.projectPath === real || (await realFolder(row.projectPath)) === real) return row.id;
  }
  return undefined;
}

/**
 * An agent as a read answers it: an agent reading ANOTHER agent gets it
 * without its private fields ({@link forReader}), so the fields with defaults are
 * optional here.
 */
const AgentAsReadSchema = AgentManifestSchema.partial({
  mcpServers: true,
  workspace: true,
}).describe(
  'An agent. Read by another agent, it leaves out persona, conventions, permissions, ' +
    'mcpServers, workspace and projectPath.'
);

/** Why a read has no permission area: reading is free. */
const READ_NOTE = 'reading the registry; another agent’s private fields are left out';
/** Why a person-only read has no permission area. */
const PERSON_READ_NOTE = 'folders on this computer; only a person reads them';

/** `mesh.list_agents`: every registered agent, with its health. */
const meshListAgentsCapability = defineCapability({
  id: 'mesh.list_agents',
  title: 'List the agents',
  description:
    'Every registered agent with its health (`healthStatus`, `lastSeenAt`), filtered by ' +
    'runtime or capability. `callerNamespace` narrows it to the namespaces that one can reach. ' +
    'Newest registered first, a page at a time: pass `nextCursor` back as `cursor` until it ' +
    'is null, or you see only the first page.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: AgentListQuerySchema.extend(PageQuerySchema.shape),
  output: z.object({ agents: z.array(AgentAsReadSchema), nextCursor: nextCursorOutput }),
  surfaces: { http: { method: 'get', path: '/api/mesh/agents' } },
  invoke: async (deps, { cursor, limit, ...filters }, context) => {
    const mesh = meshOf(deps);
    // The cursor is sealed to its reader: what an agent reads of another agent
    // differs from what the person reads. The `mesh_list` tool pages by the same
    // rule (`agent-roster-page.ts`), so the two never order the roster apart.
    const sealedFor = callerReaderKey(context);
    assertAgentRosterCursor(filters, cursor, invalidCursor, sealedFor);
    // The list draws faces, so an agent with no nickname yet gets it first (DOR-3065).
    await mesh.meshCore.ensureNicknames();
    const page = agentRosterPage(
      mesh.meshCore.listWithHealth(filters),
      filters,
      { cursor, limit },
      invalidCursor,
      sealedFor
    );
    const paths = mesh.meshCore.listWithPaths();
    const readable = await forReader(mesh, context);
    const agents = page.items.map((agent) =>
      readable(mesh.views.projectPlacementById(agent, paths))
    );
    return { agents, nextCursor: page.nextCursor };
  },
});

/** `mesh.status`: the registry's counts. */
const meshStatusCapability = defineCapability({
  id: 'mesh.status',
  title: 'Read the registry’s counts',
  description:
    'How many agents are registered, how many are active, and by runtime and project. ' +
    '`byProject` is keyed by folder, so an agent gets it empty.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: z.object({}),
  output: MeshStatusSchema,
  surfaces: { http: { method: 'get', path: '/api/mesh/status' } },
  invoke: async (deps, _input, context) => {
    const status = meshOf(deps).meshCore.getStatus();
    // Keyed by every agent's folder: a person's to read, not an agent's.
    return agentIsAsking(context) ? { ...status, byProject: {} } : status;
  },
});

/** `mesh.topology`: agents by namespace, and the rules on who may message whom. */
const meshTopologyCapability = defineCapability({
  id: 'mesh.topology',
  title: 'Read the agent network',
  description:
    'Every agent grouped by namespace, with health, schedules and the access rules. ' +
    '`namespace` scopes the view to what that namespace can reach; `*` (the default) is all.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: z.object({
    namespace: z
      .string()
      .optional()
      .describe('The namespace whose view to read. Defaults to `*`, every namespace.'),
  }),
  output: TopologyViewSchema,
  surfaces: { http: { method: 'get', path: '/api/mesh/topology', query: ['namespace'] } },
  invoke: async (deps, input, context) => {
    const mesh = meshOf(deps);
    const enriched = mesh.views.enrichTopology(
      mesh.meshCore.getTopology(input.namespace ?? '*') as TopologyView,
      mesh
    );
    const readable = await forReader(mesh, context);
    enriched.namespaces.forEach((ns) => {
      ns.agents = ns.agents.map((agent) => readable(mesh.views.projectPlacement(agent)));
    });
    return enriched;
  },
});

/** `mesh.list_denied`: the folders hidden from discovery. */
const meshListDeniedCapability = defineCapability({
  id: 'mesh.list_denied',
  title: 'List the folders hidden from discovery',
  description:
    'The folders a person hid from agent discovery, with why and when. Newest first, the folder ' +
    'breaking a tie, a page at a time: pass `nextCursor` back as `cursor` for the next. A ' +
    'folder hidden, hidden again or shown while paging can repeat or be missed.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_READ_NOTE,
  input: PageQuerySchema,
  output: z.object({ denied: z.array(DenialRecordSchema), nextCursor: nextCursorOutput }),
  surfaces: { http: { method: 'get', path: '/api/mesh/denied', audience: 'person' } },
  invoke: async (deps, query) => {
    const denied = meshOf(deps).meshCore.listDenied();
    const page = keysetPage(
      'mesh-denied',
      denied,
      (row) => [row.deniedAt, row.path],
      query,
      invalidCursor
    );
    return { denied: page.items, nextCursor: page.nextCursor };
  },
});

/** The agent a path names. */
const AgentIdInput = z.object({
  agentId: z.string().min(1).describe('The Mesh id of the agent.'),
});

/** `mesh.get_agent`: one agent. */
const meshGetAgentCapability = defineCapability({
  id: 'mesh.get_agent',
  title: 'Read one agent',
  description:
    'One registered agent by its id. Read by another agent, it leaves out persona, ' +
    'conventions, permissions, MCP servers, workspace and folder.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: AgentIdInput,
  output: AgentAsReadSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/mesh/agents/{id}',
      stability: 'stable',
      params: MESH_AGENT_PARAM,
    },
  },
  invoke: async (deps, { agentId }, context) => {
    const mesh = meshOf(deps);
    const agent = mesh.meshCore.get(agentId);
    if (!agent) throw meshRefusal('MESH_AGENT_NOT_FOUND');
    return (await forReader(mesh, context))(agent);
  },
});

/** `mesh.list_agent_paths`: every agent with the folder it lives in. */
const meshListAgentPathsCapability = defineCapability({
  id: 'mesh.list_agent_paths',
  title: 'List the agents’ folders',
  description:
    'Every registered agent with the folder it lives in, in one list. Another agent reads ' +
    'them without `projectPath`, except its own.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: z.object({}),
  output: z.object({
    agents: z.array(
      AgentPathEntrySchema.partial({ projectPath: true }).extend({
        effectiveRuntimeId: z
          .string()
          .optional()
          .describe('The runtime its turns run on, when its folder is bound to one.'),
      })
    ),
  }),
  surfaces: { http: { method: 'get', path: '/api/mesh/agents/paths' } },
  invoke: async (deps, _input, context) => {
    const mesh = meshOf(deps);
    const readable = await forReader(mesh, context);
    const agents = mesh.meshCore
      .listWithPaths()
      .map((agent) => readable(mesh.views.projectPlacement(agent)));
    return { agents };
  },
});

/** `mesh.list_reachable_agents`: the agents one agent may reach. */
const meshListReachableAgentsCapability = defineCapability({
  id: 'mesh.list_reachable_agents',
  title: 'List the agents one agent may reach',
  description:
    'Every other registered agent in a namespace this one may reach, by the namespace ' +
    'rules, in registry order, in one list. Another agent reads them without their ' +
    'private fields, except its own.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: AgentIdInput,
  output: z.object({ agents: z.array(AgentAsReadSchema) }),
  surfaces: {
    http: { method: 'get', path: '/api/mesh/agents/{id}/access', params: MESH_AGENT_PARAM },
  },
  invoke: async (deps, { agentId }, context) => {
    const mesh = meshOf(deps);
    const agents = mesh.meshCore.getAgentAccess(agentId);
    if (!agents) throw meshRefusal('MESH_AGENT_NOT_FOUND');
    return { agents: agents.map(await forReader(mesh, context)) };
  },
});

/** `mesh.agent_health`: one agent's health. */
const meshAgentHealthCapability = defineCapability({
  id: 'mesh.agent_health',
  title: 'Read one agent’s health',
  description:
    'Whether the agent is active, inactive, stale or unreachable, and when it was last seen. ' +
    'It carries no private fields, so every caller reads the same answer.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: AgentIdInput,
  output: AgentHealthSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/mesh/agents/{id}/health',
      stability: 'stable',
      params: MESH_AGENT_PARAM,
    },
  },
  invoke: async (deps, { agentId }) => {
    const health = meshOf(deps).meshCore.getAgentHealth(agentId);
    if (!health) throw meshRefusal('MESH_AGENT_NOT_FOUND');
    return health;
  },
});

/** The registry's reads, in the mesh domain. */
export const MESH_READ_CAPABILITIES = [
  meshListAgentsCapability,
  meshStatusCapability,
  meshTopologyCapability,
  meshListDeniedCapability,
  meshGetAgentCapability,
  meshListAgentPathsCapability,
  meshListReachableAgentsCapability,
  meshAgentHealthCapability,
] as const;
