/**
 * Owner notification HTTP contract projected from the same strict route schemas, and the
 * program's other two accessible reads beside its notifications one (one module, so the
 * OpenAPI domain list imports the `/accessible` family once).
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  ConfigureConnectionEventSourceSchema,
  ConnectionEventSourceStatusSchema,
  ConnectorAgentEventSubscriptionQuerySchema,
  ConnectorAgentEventSubscriptionPageSchema,
} from '@dorkos/shared/connector-event-schemas';
import {
  ConnectorAccessibleConnectionsPageSchema,
  ConnectorAccessibleOperationsPageSchema,
  ConnectorAccessibleQuerySchema,
} from '@dorkos/shared/connector-accessible-schemas';
import { problemResponse } from '../../core/openapi/problem-openapi.js';

/** Register the program's notifications read and the owner's write-only signing setup. */
export function registerConnectorEventOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/connectors/accessible/subscriptions',
    tags: ['Connections'],
    summary: 'List notifications one agent is allowed to receive',
    description:
      'Requires a verified API key and an explicit owned agent. Read-only; operation grants do not imply receive access. No event content or private service references are returned.',
    request: { query: ConnectorAgentEventSubscriptionQuerySchema },
    responses: {
      200: {
        description: 'Current agent-scoped receive grants.',
        content: { 'application/json': { schema: ConnectorAgentEventSubscriptionPageSchema } },
      },
      400: problemResponse('An agent or cursor is invalid.'),
      401: problemResponse('The API key is missing or no longer active.'),
      403: problemResponse('Agent runtime credentials cannot act as a program API key.'),
      404: problemResponse('The agent is not owned by this API key user.'),
    },
  });
  const prefix = '/api/connectors/connections/{connectionId}/events';
  const params = z.object({ connectionId: z.string().min(1) });
  const error = problemResponse(
    'Notifications are unavailable (`temporarily_unavailable`), the choice changed (`precondition_failed`) or the destination can’t take them (`destination_unavailable`).'
  );
  // What an app offers, the ones set up, choosing them, the source and removing one are
  // capabilities the mount describes (`owner-event-capabilities.ts`, DOR-4978).
  registry.registerPath({
    method: 'put',
    path: `${prefix}/source`,
    tags: ['Connections'],
    summary: 'Configure a write-only webhook signing secret',
    description:
      'Available only when setupMode is byo_webhook. The secret never appears in a response. Payload encryption uses a separately managed key.',
    request: {
      params,
      body: {
        required: true,
        content: { 'application/json': { schema: ConfigureConnectionEventSourceSchema } },
      },
    },
    responses: {
      200: {
        description: 'Local signing setup was saved; this does not prove event delivery.',
        content: { 'application/json': { schema: ConnectionEventSourceStatusSchema } },
      },
      400: error,
      403: error,
      404: error,
      503: error,
    },
  });
}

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
