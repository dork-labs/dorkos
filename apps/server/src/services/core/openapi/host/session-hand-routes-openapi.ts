/**
 * The chat routes still served by hand (`routes/sessions.ts` and its handler
 * files): handing in a finished browser recording, and a turn's images. These
 * entries describe what each route answers today; they validate nothing.
 *
 * Every route here runs the session read guard first
 * (`routes/session-read-guard.ts`): an agent caller gets `404
 * session_not_found` for a chat it may not read, the same answer as a chat
 * that does not exist.
 *
 * @module services/core/openapi/host/session-hand-routes-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { DevtoolsRecordingUploadSchema } from '@dorkos/shared/schemas';
import { problemResponse } from '../problem-openapi.js';

const TAGS = ['Sessions'];

const params = z.object({ sessionId: z.string().uuid() });

const badId = problemResponse('`invalid_request`: the chat id is not a UUID');
const clientId = z.object({
  'x-client-id': z
    .string()
    .optional()
    .describe('The app window sending it. Without it, captures still land, but nothing claims.'),
});

/** The browser bridge's one sink still served by hand: a finished recording. */
function registerRecordingSink(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/sessions/{sessionId}/devtools/recording',
    tags: TAGS,
    summary: 'Hand in a finished browser recording',
    description:
      'Multipart: the GIF as `recording` and its last frame as a PNG `keyframe`, with the ' +
      'fields below, keyed by the `requestId` the waiting tool call made. Or, with no file, ' +
      'an `error` sentence saying why there is none (multipart or JSON). The server picks ' +
      'where the file goes, inside the chat’s folder; nothing in the request names a place.',
    request: {
      params,
      headers: clientId,
      body: {
        required: true,
        content: {
          'multipart/form-data': {
            schema: DevtoolsRecordingUploadSchema.extend({
              recording: z.string().optional().openapi({ type: 'string', format: 'binary' }),
              keyframe: z.string().optional().openapi({ type: 'string', format: 'binary' }),
            }),
          },
          'application/json': { schema: DevtoolsRecordingUploadSchema },
        },
      },
    },
    responses: {
      204: { description: 'Saved, and the waiting tool call has it' },
      400: problemResponse(
        '`invalid_request` (the chat id is not a UUID, the fields failed their checks, or the ' +
          'recording is missing) or `malformed_request` (the form could not be read, or is over ' +
          'a count limit)'
      ),
      403: problemResponse(
        '`outside_boundary` or `forbidden`: the chat’s folder can no longer be written'
      ),
      404: problemResponse(
        '`not_found` (no recording is waiting for that `requestId`) or `session_not_found` (an ' +
          'agent caller may not read this chat)'
      ),
      409: problemResponse(
        '`conflict`: the upload is no longer wanted, because its page or tool call moved on'
      ),
      413: problemResponse(
        '`request_too_large`: the recording is over the upload limit, or the last frame is too large'
      ),
      500: problemResponse('`internal_error`: the recording could not be saved'),
    },
  });
}

/**
 * Register the chat routes still served by hand.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerSessionHandRoutesOpenApi(registry: OpenAPIRegistry): void {
  registerRecordingSink(registry);
  registry.registerPath({
    method: 'get',
    path: '/api/sessions/{sessionId}/attachments/{file}',
    tags: TAGS,
    summary: 'Download an image a chat’s turn made',
    description:
      'One image a turn produced, at the URL its message part carries. Served as the type it ' +
      'was stored as (PNG, JPEG, GIF or WebP), `inline`, with `X-Content-Type-Options: ' +
      'nosniff`. A request whose `If-None-Match` matches the `ETag` answers 304. Every ' +
      'refusal past the chat id is the same 404, so nothing tells whether a file exists.',
    request: {
      params: params.extend({
        file: z.string().describe('`<attachmentId>.<ext>`, as the message part names it.'),
      }),
    },
    responses: {
      200: {
        description: 'The image',
        headers: {
          ETag: { description: 'Send it back as `If-None-Match`.', schema: { type: 'string' } },
        },
        content: {
          'image/png': { schema: { type: 'string', format: 'binary' } },
          'image/jpeg': { schema: { type: 'string', format: 'binary' } },
          'image/gif': { schema: { type: 'string', format: 'binary' } },
          'image/webp': { schema: { type: 'string', format: 'binary' } },
        },
      },
      304: { description: 'Not changed: the `If-None-Match` tag still matches' },
      400: badId,
      404: problemResponse(
        '`not_found` (no such image in this chat) or `session_not_found` (an agent caller may ' +
          'not read this chat)'
      ),
      500: problemResponse('`internal_error`: the image could not be read'),
    },
  });
}
