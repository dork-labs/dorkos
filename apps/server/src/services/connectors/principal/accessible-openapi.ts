/**
 * OpenAPI entries for a program's paged reads of what one agent may use
 * through its personal API key (`routes/connector-execution.ts`): the accounts,
 * and one account's operations. Both page in the order they always had, so a
 * reader of every page gets the whole list as before.
 *
 * @module services/connectors/principal/accessible-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  ConnectorAccessibleConnectionsPageSchema,
  ConnectorAccessibleOperationsPageSchema,
  ConnectorAccessibleQuerySchema,
} from '@dorkos/shared/connector-accessible-schemas';
import { problemResponse } from '../../core/openapi/problem-openapi.js';

const PAGING =
  'A page at a time: pass `nextCursor` back as `cursor` for the next. A cursor works only for ' +
  'the agent (and account) it was given for.';

/**
 * Register the program's accessible-account and operation lists.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerConnectorAccessibleOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/connectors/accessible',
    tags: ['Connectors'],
    summary: 'List connections accessible to one owned agent',
    description:
      `By account name, then id. ${PAGING} An account granted, removed or renamed while ` +
      'paging can repeat or be missed; drop repeats by `connectionId`.',
    request: { query: ConnectorAccessibleQuerySchema },
    responses: {
      200: {
        description: 'One page of the agent-scoped accessible connections',
        content: { 'application/json': { schema: ConnectorAccessibleConnectionsPageSchema } },
      },
      400: problemResponse('The agent or page size is invalid, or the cursor is not this list’s'),
      401: problemResponse('A verified program credential is required'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/connectors/accessible/{connectionId}/operations',
    tags: ['Connectors'],
    summary: 'List exact granted operation revisions for one connection',
    description:
      `By operation slug, then revision id. ${PAGING} An operation granted or taken back while ` +
      'paging can repeat or be missed; drop repeats by `operationRevisionId`.',
    request: {
      params: z.object({ connectionId: z.string().min(1) }),
      query: ConnectorAccessibleQuerySchema,
    },
    responses: {
      200: {
        description: 'One page of the exact agent-scoped operation revisions',
        content: { 'application/json': { schema: ConnectorAccessibleOperationsPageSchema } },
      },
      400: problemResponse('The agent or page size is invalid, or the cursor is not this list’s'),
      404: problemResponse('Connection absent, ungranted, or owned by someone else'),
    },
  });
}
