/**
 * Sending an event to a canvas document (`POST /api/canvas/docs/{id}/events`,
 * `routes/canvas-doc-events.ts`). The entry describes what the route answers
 * today; it validates nothing. Reading the channel and one event's receipt are
 * capabilities (`services/canvas/doc-channel/doors/doc-read-capabilities.ts`).
 *
 * @module services/core/openapi/host/doc-events-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  CanvasChannelEventIdSchema,
  CanvasChannelEventReceiptSchema,
  CanvasChannelEventTypeSchema,
} from '@dorkos/shared/canvas-channel-schemas';
import { problemResponse } from '../problem-openapi.js';

/**
 * A page's event as the API document shows it. The route parses it with
 * `PageEventSchema`, whose recursive JSON payload the generated client cannot
 * spell, so the payload is shown as any JSON value.
 */
const PageEventDoc = z
  .object({
    v: z.literal(1),
    id: CanvasChannelEventIdSchema.describe('A UUID the page makes; a repeat is a duplicate.'),
    type: CanvasChannelEventTypeSchema.describe(
      'Dot-separated. Types starting `doc.` or `state.`, and a few others, are kept for DorkOS.'
    ),
    payload: z.unknown().describe('Any JSON value.'),
    coalesceKey: z.string().min(1).max(128).optional(),
    ts: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

/**
 * Register the document event write.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerDocEventsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/canvas/docs/{id}/events',
    tags: ['Canvas'],
    summary: 'Send an event from a document to its channel',
    description:
      'Records one event a canvas document’s page sent, and passes it to each route the ' +
      'document has on for its type. The whole event is at most 16 KB. Sending the same `id` ' +
      'again answers the first receipt with 200 and records nothing.',
    request: {
      params: z.object({ id: z.string().min(1).max(200).describe('The document.') }),
      body: { required: true, content: { 'application/json': { schema: PageEventDoc } } },
    },
    responses: {
      200: {
        description: 'Already recorded: the first receipt',
        content: { 'application/json': { schema: CanvasChannelEventReceiptSchema } },
      },
      201: {
        description: 'Recorded, with where it went',
        content: { 'application/json': { schema: CanvasChannelEventReceiptSchema } },
      },
      400: problemResponse(
        '`invalid_request` (the event or the document id is not valid) or `malformed_request` ' +
          '(the body is not JSON)'
      ),
      401: problemResponse('`agent_identity_unverified`: the agent token could not be confirmed'),
      403: problemResponse('`forbidden`: the caller cannot use this document'),
      404: problemResponse('`not_found`: the document is not available'),
      409: problemResponse('`conflict`: the document changed; refresh it before trying again'),
      413: problemResponse('`request_too_large`: the event is too large'),
      422: problemResponse('`invalid_request`: the document’s app does not accept this event'),
      429: problemResponse(
        '`rate_limited`: the document has too many pending events; `retryAfterMs` says how long ' +
          'to wait'
      ),
      500: problemResponse('`internal_error`: the event could not be handled'),
      503: problemResponse('`temporarily_unavailable`: document events are not up yet'),
      507: problemResponse('`internal_error`: the event could not be saved'),
    },
  });
}
