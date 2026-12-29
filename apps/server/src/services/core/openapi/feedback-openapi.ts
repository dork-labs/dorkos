/**
 * The feedback route left by hand (`routes/feedback.ts`): previewing the room
 * excerpt a report would attach. This entry describes what the route answers
 * today; it validates nothing. Sending a report (`feedback.create`) and reading
 * this install's own back (`feedback.list_mine`) the mount describes (DOR-4978).
 *
 * @module services/core/openapi/feedback-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { MAX_FEEDBACK_ROOM_ID_LEN } from '@dorkos/shared/telemetry-events';
import { problemResponse } from './problem-openapi.js';

const TAGS = ['Feedback'];

/**
 * Register the feedback route.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerFeedbackOpenApi(registry: OpenAPIRegistry): void {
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
