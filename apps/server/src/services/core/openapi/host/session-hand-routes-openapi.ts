/**
 * The chat routes still served by hand (`routes/sessions.ts` and its handler
 * files): fork, reload plugins and Switch now, the browser bridge's three
 * sinks, and a turn's images. These entries describe what each route answers
 * today; they validate nothing. DOR-5521 moves fork, Switch now and reload
 * plugins onto the capability mount later.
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
import {
  DevtoolsActionResultSchema,
  DevtoolsIngestSchema,
  DevtoolsRecordingUploadSchema,
  ForkSessionRequestSchema,
  ReloadPluginsResultSchema,
  SessionSchema,
} from '@dorkos/shared/schemas';
import { problemResponse } from '../problem-openapi.js';

const TAGS = ['Sessions'];

const params = z.object({ sessionId: z.string().uuid() });

const badId = problemResponse('`invalid_request`: the chat id is not a UUID');
const unreadable = problemResponse(
  '`session_not_found`: an agent caller may not read this chat (the same answer as no such chat)'
);
const clientId = z.object({
  'x-client-id': z
    .string()
    .optional()
    .describe('The app window sending it. Without it, captures still land, but nothing claims.'),
});

/** Fork, reload plugins and Switch now: the turn controls still served by hand. */
function registerTurnControls(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/sessions/{sessionId}/fork',
    tags: TAGS,
    summary: 'Fork a chat into a new one',
    description:
      'Copies the chat into a new, separate chat, whole or up to `upToMessageId`. It runs in ' +
      'the folder `cwd` names, else a verified agent’s own folder, else the server’s default, ' +
      'and only where the caller may start a chat.',
    request: {
      params,
      query: z.object({
        cwd: z.string().optional().describe('The folder the new chat runs in.'),
      }),
      body: {
        required: true,
        description: 'Send `{}` to fork the whole chat under the title it derives.',
        content: { 'application/json': { schema: ForkSessionRequestSchema } },
      },
    },
    responses: {
      201: {
        description: 'The new chat',
        content: { 'application/json': { schema: SessionSchema } },
      },
      400: problemResponse(
        '`invalid_request`: the chat id is not a UUID, the body failed its checks, or the ' +
          'folder’s path has a character paths can’t hold'
      ),
      403: problemResponse(
        '`outside_boundary` (the folder is outside the ones DorkOS may use), `forbidden` ' +
          '(DorkOS may not read the folder), `protected_folder` (the folder holds private ' +
          'files), or `desk_not_own` (the caller may not start a chat there)'
      ),
      404: problemResponse(
        '`session_not_found`: no such chat, nothing was forked, or an agent caller may not read it'
      ),
      500: problemResponse('`internal_error`: the fork failed'),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/sessions/{sessionId}/reload-plugins',
    tags: TAGS,
    summary: 'Reload a chat’s plugins from disk',
    description:
      'Asks the chat’s running agent to read its plugins and commands again, and answers what ' +
      'it loaded. Takes no body. The chat needs a running agent, so send a message first.',
    request: { params },
    responses: {
      200: {
        description: 'What the agent loaded',
        content: { 'application/json': { schema: ReloadPluginsResultSchema } },
      },
      400: badId,
      404: unreadable,
      409: problemResponse('`conflict`: the chat has no running agent yet; send a message first'),
      500: problemResponse('`internal_error`: the reload failed'),
      501: problemResponse('`not_supported`: this chat’s program can’t reload plugins'),
      504: problemResponse(
        '`temporarily_unavailable`: the agent didn’t confirm the reload. It may still apply, ' +
          'so check before retrying'
      ),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/sessions/{sessionId}/process/switch',
    tags: TAGS,
    summary: 'Switch now: run the waiting message, ending background work',
    description:
      'A message held while the agent finishes background work runs now, and that work ends. ' +
      'Only the owner of this DorkOS may do this. Takes no body. `switched: false` means no ' +
      'agent was running, which is a normal answer: the held message is already on its way.',
    request: { params },
    responses: {
      200: {
        description: 'Whether a running agent was switched',
        content: {
          'application/json': { schema: z.object({ switched: z.boolean() }) },
        },
      },
      400: badId,
      403: problemResponse(
        '`person_only` (an agent, or anything but a signed-in person) or `owner_only` (a person ' +
          'who does not own this DorkOS)'
      ),
      404: unreadable,
    },
  });
}

/** The browser bridge's sinks: captures, one action's result, and a finished recording. */
function registerDevtoolsSinks(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/sessions/{sessionId}/devtools/ingest',
    tags: TAGS,
    summary: 'Hand in a page’s console, network and screenshot captures',
    description:
      'The app forwards what a chat’s preview page reported, for the agent’s browser tools to ' +
      'read as unverified page evidence. Any well-formed chat id is taken, known or not. ' +
      'Captures are held in memory only, within a per-chat budget.',
    request: {
      params,
      headers: clientId,
      body: { required: true, content: { 'application/json': { schema: DevtoolsIngestSchema } } },
    },
    responses: {
      204: { description: 'Taken' },
      400: problemResponse(
        '`invalid_request`: the chat id is not a UUID, or the batch failed its checks'
      ),
      404: unreadable,
      413: problemResponse(
        '`request_too_large`: a list, a console entry or the screenshot is over its size limit'
      ),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/sessions/{sessionId}/devtools/action',
    tags: TAGS,
    summary: 'Hand in the result of one browser action',
    description:
      'What one click, typing or other action the agent asked for did on the page, keyed by ' +
      'its `requestId`. A result nothing is waiting for any more is taken and dropped.',
    request: {
      params,
      headers: clientId,
      body: {
        required: true,
        content: { 'application/json': { schema: DevtoolsActionResultSchema } },
      },
    },
    responses: {
      204: { description: 'Taken' },
      400: problemResponse(
        '`invalid_request`: the chat id is not a UUID, or the result failed its checks'
      ),
      404: unreadable,
    },
  });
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
  registerTurnControls(registry);
  registerDevtoolsSinks(registry);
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
