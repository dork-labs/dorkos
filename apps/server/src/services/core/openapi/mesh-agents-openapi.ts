/**
 * The agent registry routes still served by hand (`routes/mesh.ts`): who one
 * agent may reach, its health, and its heartbeat. These entries describe what
 * the routes answer today; they validate nothing.
 *
 * @module services/core/openapi/mesh-agents-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  AgentHealthSchema,
  AgentManifestSchema,
  HeartbeatRequestSchema,
} from '@dorkos/shared/mesh-schemas';
import { problemResponse } from './problem-openapi.js';

const TAGS = ['Mesh'];

/**
 * An agent as the reads answer it, the same form `mesh.list_agents` documents
 * (`services/mesh/doors/mesh-read-capabilities.ts`): read by another agent, it
 * leaves its private fields out, so the fields with defaults are optional.
 */
const AgentAsReadSchema = AgentManifestSchema.partial({
  mcpServers: true,
  workspace: true,
}).describe(
  'An agent. Read by another agent, it leaves out persona, conventions, permissions, ' +
    'mcpServers, workspace and projectPath.'
);

const params = z.object({ id: z.string().describe('The agent’s id.') });

const NO_AGENT = problemResponse('`not_found`: no agent with that id');

/**
 * Register the hand-served registry reads and the heartbeat.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerMeshAgentsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/mesh/agents/{id}/access',
    tags: TAGS,
    summary: 'List the agents one agent may reach',
    description:
      'Every other registered agent in a namespace this one may reach, by the namespace ' +
      'rules, in registry order, in one list. Another agent reads them without their private fields, except its own.',
    request: { params },
    responses: {
      200: {
        description: 'The agents it may reach',
        content: {
          'application/json': { schema: z.object({ agents: z.array(AgentAsReadSchema) }) },
        },
      },
      404: NO_AGENT,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/mesh/agents/{id}/health',
    tags: TAGS,
    summary: 'Read one agent’s health',
    description:
      'Whether the agent is active, inactive, stale or unreachable, and when it was last seen. It carries ' +
      'no private fields, so every caller reads the same answer.',
    request: { params },
    responses: {
      200: {
        description: 'The agent’s health',
        content: { 'application/json': { schema: AgentHealthSchema } },
      },
      404: NO_AGENT,
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/mesh/agents/{id}/heartbeat',
    tags: TAGS,
    summary: 'Say an agent is alive',
    description:
      'Marks the agent seen now, under `event` (`heartbeat` when left out). A body that is not ' +
      'this shape counts as a plain heartbeat; it is never refused. When the agent’s health ' +
      'changes, the Activity feed says so as DorkOS, not as the caller. A network sign-in may ' +
      'send it.',
    request: {
      params,
      body: { content: { 'application/json': { schema: HeartbeatRequestSchema } } },
    },
    responses: {
      200: {
        description: 'Seen',
        content: { 'application/json': { schema: z.object({ success: z.literal(true) }) } },
      },
      404: NO_AGENT,
    },
  });
}
