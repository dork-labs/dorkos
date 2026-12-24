/**
 * The one DorkOS account read the app still calls by hand, in the API document: where the
 * account signs a person in to a space (`routes/cloud-communities.ts`). The organization,
 * credits and hosted-space reads and writes are capabilities the mount describes
 * (`services/core/cloud/doors/cloud-domains.ts`, DOR-4978). This entry describes what the route
 * answers; it validates nothing.
 *
 * @module services/core/openapi/host/cloud-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { problemResponse } from '../problem-openapi.js';

/**
 * Register `GET /api/cloud/communities/sign-in-hosts`.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerCloudOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/cloud/communities/sign-in-hosts',
    operationId: 'cloud.get_community_sign_in_hosts',
    tags: ['Cloud'],
    summary: 'List the space servers where the account signs a person in',
    description:
      'Bare origins. While the spaces experiment is off, this is the only route of its group that ' +
      'answers, and only about the official space’s server. Every answer is sent ' +
      '`Cache-Control: no-store`.',
    responses: {
      200: {
        description:
          'The origins, or `available: false` when this computer is not linked, the service does ' +
          'not offer this sign-in, or (spaces off) the official space’s server is not among them',
        content: {
          'application/json': {
            schema: z.union([
              z.object({ available: z.literal(false) }),
              z.object({ available: z.literal(true), origins: z.array(z.string()) }),
            ]),
          },
        },
      },
      502: problemResponse(
        '`upstream_unavailable`: the DorkOS account could not be reached, or answered with an error. ' +
          'Nothing from its answer is passed on'
      ),
    },
  });
}
