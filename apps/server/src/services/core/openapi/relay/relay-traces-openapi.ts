/**
 * The OpenAPI entry for removing a group of dead letters, which stays by hand
 * (`routes/relay.ts`): the capability mount reads a `DELETE`'s input from the
 * query, and this route takes a JSON body. The message views it sat beside are
 * capabilities the mount serves (`services/relay/bus-doors/`, DOR-4978). This
 * entry describes what the route answers; it validates nothing. DOR-5519
 * removes it with its caller when Relay's messages join the one message system.
 *
 * @module services/core/openapi/relay/relay-traces-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { INTERNAL_ERROR_RESPONSE, problemResponse } from '../problem-openapi.js';

const TAGS = ['Relay'];

/**
 * Register removing a group of dead letters.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerRelayTracesOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'delete',
    path: '/api/relay/dead-letters',
    tags: TAGS,
    summary: 'Remove a group of dead letters',
    description:
      'Removes every dead letter from one sender for one reason, as `GET /api/relay/dead-letters/aggregated` groups them.',
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({ source: z.string().min(1), reason: z.string().min(1) }),
          },
        },
      },
    },
    responses: {
      200: {
        description: 'Removed',
        content: {
          'application/json': {
            schema: z.object({ removed: z.number().int().describe('How many were removed.') }),
          },
        },
      },
      400: problemResponse('`invalid_request`: `source` or `reason` is missing.'),
      500: INTERNAL_ERROR_RESPONSE,
    },
  });
}
