/**
 * The OpenAPI entry for the chat connection route that stays by hand (`routes/relay-adapters.ts`):
 * testing a chat route. Every other connection route is a capability the mount serves, documented
 * from its own declaration (`services/relay/bus-doors/`, `services/relay/setup-reads/`,
 * DOR-4978). This entry describes what the route answers; it validates nothing.
 *
 * A write under `/api/relay/bindings` is
 * refused from a device on your network with `403 not_from_network`: only the
 * person at this computer changes who reaches the agents.
 *
 * @module services/core/openapi/relay/relay-adapter-controls-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { BindingTestResultSchema } from '@dorkos/shared/relay-schemas';
import { problemResponse } from '../problem-openapi.js';

const TAGS = ['Relay'];

const fromNetwork =
  '`not_from_network`: sent from a device on your network. Change who reaches your agents only at this computer.';

/** The chat route test. */
function registerConnectionReadsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/relay/bindings/{id}/tests',
    tags: TAGS,
    summary: 'Test a chat route',
    description:
      'Sends a test message through the chat route’s matching, without starting the agent, and answers where it would have gone. At most 10 tests a minute per caller; every attempt counts.',
    request: { params: z.object({ id: z.string().describe('The chat route’s id.') }) },
    responses: {
      200: {
        description: 'How the test went',
        headers: {
          'RateLimit-Policy': { description: '`10;w=60`.', schema: { type: 'string' } },
          'RateLimit-Limit': { description: '`10`.', schema: { type: 'string' } },
          'RateLimit-Remaining': {
            description: 'Tests left in this minute.',
            schema: { type: 'string' },
          },
          'RateLimit-Reset': {
            description: 'Seconds until the minute resets.',
            schema: { type: 'string' },
          },
        },
        content: { 'application/json': { schema: BindingTestResultSchema } },
      },
      403: problemResponse(fromNetwork),
      404: problemResponse('`not_found`: no chat route with that id.'),
      409: problemResponse('`chat_route_paused`: the chat route is paused. Resume it to test it.'),
      429: problemResponse('`rate_limited`: more than 10 tests this minute.'),
      500: problemResponse('`internal_error`: the test could not run.'),
      503: problemResponse('`temporarily_unavailable`: chat routes are still starting.'),
    },
  });
}

/**
 * Register the chat connection route that stays by hand.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerRelayAdapterControlsOpenApi(registry: OpenAPIRegistry): void {
  registerConnectionReadsOpenApi(registry);
}
