/**
 * The feedback routes (`routes/feedback.ts`): sending a report, reading this
 * install's own reports back, and previewing the room excerpt a report would
 * attach. These entries describe what the routes answer today; they validate
 * nothing. `FeedbackListItem` is an interface in
 * `@dorkos/shared/telemetry-events`, mirrored here by hand.
 *
 * @module services/core/openapi/feedback-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  FEEDBACK_TRACKING_STATUSES,
  FeedbackSubmissionSchema,
  MAX_FEEDBACK_ROOM_ID_LEN,
} from '@dorkos/shared/telemetry-events';
import { problemResponse } from './problem-openapi.js';

const TAGS = ['Feedback'];

/** Mirrors `FeedbackListItem`: the reporter's own words, never contact details or ticket ids. */
const FeedbackListItemSchema = z
  .object({
    id: z.string().describe('The report’s id, also its public tracking page’s.'),
    kind: FeedbackSubmissionSchema.shape.kind,
    message: z.string().describe('The words the reporter sent.'),
    status: z.enum(FEEDBACK_TRACKING_STATUSES),
    createdAt: z.string().describe('When it arrived, ISO 8601.'),
    shippedVersion: z
      .string()
      .optional()
      .describe('The DorkOS version it shipped in, once `status` is `shipped`.'),
    hasScreenshot: z.boolean(),
    hasTranscript: z.boolean(),
  })
  .openapi('FeedbackListItem');

/**
 * Register the feedback routes.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerFeedbackOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/feedback',
    tags: TAGS,
    summary: 'Send a report to the DorkOS team',
    description:
      'Sends what the person wrote: general feedback, a bug or an idea. Only a person sends ' +
      'one; pressing Send is their consent. Who sent it comes from who is signed in, never from ' +
      'the body, and not at all when `anonymous` is set. DorkOS itself adds the chat or ' +
      'room excerpt and the server log a bug asked for. The body may be up to 2 MB, for an ' +
      'attached screenshot. A report that could not be delivered is still a `200`, with ' +
      '`ok: false`.',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: FeedbackSubmissionSchema } },
      },
    },
    responses: {
      200: {
        description: 'Whether the report reached the DorkOS team',
        content: { 'application/json': { schema: z.object({ ok: z.boolean() }) } },
      },
      400: problemResponse('`invalid_request`: the report fails its checks'),
      403: problemResponse('`person_only`: an agent token came with the request'),
      413: problemResponse('`request_too_large`: the body is over 2 MB'),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/feedback/mine',
    tags: TAGS,
    summary: 'List the reports this install sent',
    description:
      'This install’s own reports and where each stands, newest first, read from the DorkOS ' +
      'feedback site for the app. The site answers at most 200.',
    responses: {
      200: {
        description: 'This install’s reports',
        content: { 'application/json': { schema: z.array(FeedbackListItemSchema) } },
      },
      502: problemResponse('`upstream_unavailable`: the feedback site could not be read'),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/feedback/room-transcript',
    tags: TAGS,
    summary: 'Preview the room excerpt a report would attach',
    description:
      'The room’s latest messages as a report sent now would attach them, read as the caller ' +
      'and cleaned the same way. `throughSeq` is the newest message shown; a report sends it ' +
      'back so nothing that lands later goes unseen. A room the caller cannot see answers like ' +
      'an empty one: empty `text` and `throughSeq: null`.',
    request: {
      query: z.object({ roomId: z.string().min(1).max(MAX_FEEDBACK_ROOM_ID_LEN) }),
    },
    responses: {
      200: {
        description: 'The excerpt',
        content: {
          'application/json': {
            schema: z.object({ text: z.string(), throughSeq: z.number().int().nullable() }),
          },
        },
      },
      400: problemResponse('`invalid_request`: no `roomId`, or one over 128 characters'),
    },
  });
}
