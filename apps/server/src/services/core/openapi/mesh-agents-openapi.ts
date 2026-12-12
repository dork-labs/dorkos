/**
 * The agent registry's heartbeat, still served by hand (`routes/mesh.ts`). This
 * entry describes what the route answers today; it validates nothing.
 *
 * @module services/core/openapi/mesh-agents-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { HeartbeatRequestSchema } from '@dorkos/shared/mesh-schemas';
import { problemResponse } from './problem-openapi.js';

const TAGS = ['Mesh'];

const params = z.object({ id: z.string().describe('The agent’s id.') });

const NO_AGENT = problemResponse('`not_found`: no agent with that id');

/**
 * Register the hand-served heartbeat.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerMeshAgentsOpenApi(registry: OpenAPIRegistry): void {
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
