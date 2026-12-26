/** Owner notification HTTP contract projected from the same strict route schemas. */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  ConnectionEventSubscriptionSchema,
  CreateConnectionEventSubscriptionSchema,
  ConfigureConnectionEventSourceSchema,
  ConnectionEventSourceStatusSchema,
} from '@dorkos/shared/connector-event-schemas';
import { problemResponse } from '../../core/openapi/problem-openapi.js';

/** Register the owner-only receive-consent and write-only signing setup routes. */
export function registerConnectorEventOpenApi(registry: OpenAPIRegistry): void {
  const prefix = '/api/connectors/connections/{connectionId}/events';
  const params = z.object({ connectionId: z.string().min(1) });
  const error = problemResponse(
    'Notifications are unavailable (`temporarily_unavailable`), the choice changed (`precondition_failed`) or the destination can’t take them (`destination_unavailable`).'
  );
  // What an app offers, the ones set up, the source and removing one are capabilities the mount
  // describes (`owner-event-capabilities.ts`, DOR-4978).
  registry.registerPath({
    method: 'post',
    path: `${prefix}/subscriptions`,
    tags: ['Connections'],
    summary: 'Approve an exact notification destination',
    description:
      'The requestId identifies one immutable explicit owner decision. Changing its scope conflicts; revocation cannot be undone by replay.',
    request: {
      params,
      body: {
        required: true,
        content: { 'application/json': { schema: CreateConnectionEventSubscriptionSchema } },
      },
    },
    responses: {
      201: {
        description: 'The exact receive consent is active.',
        content: { 'application/json': { schema: ConnectionEventSubscriptionSchema } },
      },
      202: {
        description: 'Consent is recorded; remote acknowledgement is pending.',
        content: { 'application/json': { schema: ConnectionEventSubscriptionSchema } },
      },
      403: error,
      404: error,
      409: error,
      503: error,
    },
  });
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
