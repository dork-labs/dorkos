/**
 * The OpenAPI entry for turning the per-app writes-back switch on or off (DOR-4794), projected
 * from the schemas the route answers with. Reading the access changes and the switch, and Undo
 * of an agent's access change, are capabilities the mount describes (DOR-4978).
 *
 * @module services/connectors/access/exclusions-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  ConnectorWritesBackChangeRequestSchema,
  ConnectorWritesBackChangeSchema,
} from '@dorkos/shared/connector-exclusion-schemas';
import { problemResponse } from '../../core/openapi/problem-openapi.js';

/**
 * Register the exclusion routes.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerConnectorExclusionsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'put',
    path: '/api/connectors/connections/{connectionId}/writes-back',
    tags: ['Connectors'],
    summary: 'Let agents write back to an app they only read, or stop it',
    description:
      'Owner only; no agent or program can set it. Turning it on needs `confirmsNoOutsideSync`: ' +
      'DorkOS cannot see whether the app copies what it holds to another place on its own, so ' +
      'the person confirms it does not, and the time is kept. Turning it off answers at once.',
    request: {
      params: z.object({ connectionId: z.string().min(1) }),
      body: { content: { 'application/json': { schema: ConnectorWritesBackChangeRequestSchema } } },
    },
    responses: {
      200: {
        description: 'What the change did',
        content: { 'application/json': { schema: ConnectorWritesBackChangeSchema } },
      },
      422: problemResponse(
        '`app_not_supported`: the switch is not offered for this app, because its changes can reach other people'
      ),
      400: problemResponse('The body is invalid, or turns it on without the confirmation'),
      404: problemResponse('`not_found`: no such app account here, or it belongs to someone else'),
    },
  });
}
