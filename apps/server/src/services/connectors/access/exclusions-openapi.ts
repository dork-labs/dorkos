/**
 * OpenAPI entries for leaving one agent out of a connection's every-agent
 * share (DOR-3961), Undo of an agent's access change, and turning the per-app writes-back
 * switch on or off (DOR-4794), projected from the schemas the routes answer with. Reading the
 * access changes and the switch are capabilities the mount describes (DOR-4978).
 *
 * @module services/connectors/access/exclusions-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  ConnectorAccessChangeUndoSchema,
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
    method: 'post',
    path: '/api/connectors/access-changes/{changeId}/reversal',
    operationId: 'connectors.reverse_access_change',
    tags: ['Connectors'],
    summary: "Undo an agent's change to an agent's access",
    description:
      'Owner only. Puts back the access the change took away, including letting an agent back ' +
      'into a share. Refused when access changed since, so a later choice is never overwritten.',
    request: { params: z.object({ changeId: z.string().min(1) }) },
    responses: {
      200: {
        description: 'Put back',
        content: { 'application/json': { schema: ConnectorAccessChangeUndoSchema } },
      },
      404: problemResponse('`not_found`: nothing to undo under that id'),
      412: problemResponse('`precondition_failed`: access changed since'),
    },
  });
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
