/**
 * OpenAPI entries for Relay's message views that stay by hand
 * (`routes/relay.ts`, `routes/debug.ts`): the grouped exchanges, the grouped
 * dead letters and their removal, one message's trace, the delivery metrics,
 * and the operator's trace read. These entries describe what the routes
 * answer; they validate nothing. DOR-5519 removes these views with their
 * callers when Relay's messages join the one message system.
 *
 * @module services/core/openapi/relay/relay-traces-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  DeliveryMetricsSchema,
  RelayConversationSchema,
  TraceSpanSchema,
  TraceSpanStatusSchema,
} from '@dorkos/shared/relay-schemas';
import { INTERNAL_ERROR_RESPONSE, problemResponse } from '../problem-openapi.js';

const TAGS = ['Relay'];

const tracingOff = '`not_found`: delivery tracing is off here.';

/** Dead letters grouped by sender and reason, as `GET /api/relay/dead-letters/aggregated` answers. */
const DeadLetterGroupSchema = z.object({
  source: z.string().describe('The sender, or `unknown` when the envelope could not be read.'),
  reason: z.string().describe('Why the messages were not delivered.'),
  count: z.number().int(),
  firstSeen: z.string().describe('When the first of them failed (ISO 8601).'),
  lastSeen: z.string().describe('When the latest of them failed (ISO 8601).'),
  sample: z.unknown().describe('One of the group’s envelopes; null when it could not be read.'),
});

/** The grouped exchanges and the dead letters. */
function registerRelayViewsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/relay/conversations',
    tags: TAGS,
    summary: 'List message exchanges',
    description:
      'The latest 50 Relay messages, each request grouped with its replies and labelled with readable names. Every exchange listed today is `outbound`.',
    responses: {
      200: {
        description: 'The exchanges, newest first',
        content: {
          'application/json': {
            schema: z.object({ conversations: z.array(RelayConversationSchema) }),
          },
        },
      },
      500: problemResponse('`internal_error`: the exchanges could not be listed.'),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/relay/dead-letters/aggregated',
    tags: TAGS,
    summary: 'List dead letters grouped by sender and reason',
    description: 'Every dead letter, grouped by sender and reason, with a count and one sample.',
    responses: {
      200: {
        description: 'The groups',
        content: {
          'application/json': { schema: z.object({ groups: z.array(DeadLetterGroupSchema) }) },
        },
      },
      500: INTERNAL_ERROR_RESPONSE,
    },
  });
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

/** One message's trace, the delivery metrics, and the operator's trace read. */
function registerRelayTraceReadsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/relay/messages/{messageId}/trace',
    tags: TAGS,
    summary: 'Read a message’s delivery trace',
    description: 'Every step of the delivery the message belongs to.',
    request: { params: z.object({ messageId: z.string() }) },
    responses: {
      200: {
        description: 'The trace',
        content: {
          'application/json': {
            schema: z.object({ traceId: z.string(), spans: z.array(TraceSpanSchema) }),
          },
        },
      },
      404: problemResponse(`${tracingOff} Or no trace for that message.`),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/relay/trace/metrics',
    tags: TAGS,
    summary: 'Read delivery metrics',
    description:
      'Delivery counts and times for the last 24 hours. An adapter connecting or disconnecting is not counted.',
    responses: {
      200: {
        description: 'The metrics',
        content: { 'application/json': { schema: DeliveryMetricsSchema } },
      },
      404: problemResponse(tracingOff),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/debug/relay/traces/{traceId}',
    tags: ['Debug'],
    summary: 'Read every step of one delivery',
    description:
      'For an operator mid-incident. Each step names its message, address, status and times, and only whether it failed: an error’s own text never leaves the server.',
    request: { params: z.object({ traceId: z.string() }) },
    responses: {
      200: {
        description: 'The steps',
        content: {
          'application/json': {
            schema: z.object({
              spans: z.array(
                z.object({
                  messageId: z.string(),
                  subject: z.string(),
                  status: TraceSpanStatusSchema,
                  kind: z.enum(['delivery', 'lifecycle']),
                  sentAt: z.string(),
                  deliveredAt: z.string().nullable(),
                  hasError: z.boolean(),
                })
              ),
              available: z
                .boolean()
                .describe('False when delivery tracing is off here; `spans` is then empty.'),
            }),
          },
        },
      },
      500: INTERNAL_ERROR_RESPONSE,
    },
  });
}

/**
 * Register Relay's message views that stay by hand.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerRelayTracesOpenApi(registry: OpenAPIRegistry): void {
  registerRelayViewsOpenApi(registry);
  registerRelayTraceReadsOpenApi(registry);
}
