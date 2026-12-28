/** HTTP contract for private, caller-owned launch folder references. */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { problemResponse } from '../../core/openapi/problem-openapi.js';

/** Register the launch-location read. */
export function registerSessionLocationsOpenApi(registry: OpenAPIRegistry): void {
  const error = problemResponse;
  // Saving a folder and starting a chat are capabilities on the mount, which document themselves
  // (DOR-4978).
  registry.registerPath({
    method: 'get',
    path: '/api/session-locations/{id}',
    tags: ['Sessions'],
    summary: 'Resolve a private session folder reference',
    description:
      'Resolves only the caller’s own reference and revalidates the current filesystem boundary. Unknown references and references owned by someone else both return 404.',
    request: { params: z.object({ id: z.uuid() }) },
    responses: {
      200: {
        description: 'Allowed folder.',
        content: { 'application/json': { schema: z.object({ cwd: z.string() }) } },
      },
      403: error('Caller, request origin or filesystem boundary refused.'),
      404: error('Reference not found.'),
    },
  });
}
