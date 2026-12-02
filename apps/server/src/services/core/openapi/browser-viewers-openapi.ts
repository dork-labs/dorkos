/**
 * The app's view of an agent's browser page (`/api/browser-viewers`), in the
 * internal part of the API document. These entries describe what the routes
 * answer; they validate nothing (`routes/browser-viewers.ts` and
 * `routes/browser-viewer-controls.ts` do).
 *
 * @module services/core/openapi/browser-viewers-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  browserViewerInputSchema,
  viewerControlRefSchema,
  viewerMetadataSchema,
  viewerOperationSchema,
  viewerOutcomeSchema,
  viewerPaintSchema,
  viewerSecretSchema,
} from '@dorkos/shared/browser-viewer-control';
import { problemResponse } from './problem-openapi.js';

const TAGS = ['Local browser'];

const authority =
  'Only the owner, signed in to DorkOS on this computer, can call this route: no agent, ' +
  'API key or approval token. ';
const controls = 'Answers only while browser controls are on. ';

/** The view's state, as every answer in the group carries it. */
const metadataSchema = viewerMetadataSchema.openapi('BrowserViewerMetadata');

const viewerParams = z.object({
  viewerId: viewerSecretSchema.describe('The view, as `POST /api/browser-viewers` answered it.'),
});

/** What every person control answers: the view's state, and the operation's result. */
const controlAnswer = z
  .object({
    metadata: metadataSchema,
    outcome: viewerOutcomeSchema
      .optional()
      .describe('How the operation ended. A repeated sequence answers the first outcome again.'),
    text: z
      .string()
      .max(65_536)
      .optional()
      .describe('The text selected on the page, for a copy. Left out when nothing is selected.'),
  })
  .strict()
  .openapi('BrowserViewerControlAnswer');

/** Refusals every route in the group can answer, before or inside its handler. */
const refusals = {
  400: problemResponse(
    '`invalid_request`: the body failed its checks, could not be read, or is over 16 KB'
  ),
  403: problemResponse(
    '`operator_only` (not at this computer), `person_only` (no signed-in owner, or an agent, API ' +
      'key or approval token came with the request), or `owner_only` (no such view, or it is not ' +
      'yours, or its nonce or receipt is wrong, or it ended)'
  ),
  503: problemResponse(
    '`temporarily_unavailable`: browser viewing is off, or the page stopped or changed'
  ),
};
const controlRefusals = {
  ...refusals,
  409: problemResponse(
    '`conflict`: another operation holds the view, the result is uncertain, or the file picker got stuck'
  ),
  412: problemResponse(
    '`precondition_failed`: the page, its size or the control changed since the app last read it, ' +
      'or the sequence is out of order'
  ),
  503: problemResponse(
    '`temporarily_unavailable`: browser viewing or browser controls are off, or the page stopped or changed'
  ),
};
const controlResponse = {
  200: {
    description: 'Done. The view’s state, and how the operation ended',
    content: { 'application/json': { schema: controlAnswer } },
  },
  ...controlRefusals,
};
const metadataResponse = {
  200: {
    description: 'Done. The view’s state',
    content: { 'application/json': { schema: z.object({ metadata: metadataSchema }) } },
  },
  ...controlRefusals,
};
const jsonBody = (schema: z.ZodType) => ({
  required: true,
  content: { 'application/json': { schema } },
});

/** Open a view, read its frames and close it. */
function registerViewerOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/browser-viewers',
    tags: TAGS,
    summary: 'Watch a chat’s browser page',
    description:
      authority +
      'Opens a short-lived view of the page the chat already uses. It never opens or picks a page. ' +
      'Keep the `viewerId` and `nonce`: every other route in this group needs both.',
    request: {
      body: jsonBody(z.object({ chatId: z.string().min(1).max(128) }).strict()),
    },
    responses: {
      201: {
        description: 'The view is open',
        content: {
          'application/json': {
            schema: z
              .object({
                viewerId: viewerSecretSchema,
                nonce: viewerSecretSchema,
                binding: z
                  .object({
                    chatId: z.string(),
                    profileId: z.string().nullable(),
                    connectionId: z.string(),
                    tabId: z.string(),
                  })
                  .strict()
                  .describe('The page this view shows.'),
                metadata: metadataSchema,
              })
              .strict(),
          },
        },
      },
      ...refusals,
      403: problemResponse(
        '`operator_only` (not at this computer), `person_only` (no signed-in owner, or an agent, ' +
          'API key or approval token came with the request), or `owner_only` (the chat’s page ' +
          'is not yours to watch)'
      ),
      409: problemResponse('`conflict`: the page’s view is closing'),
      429: problemResponse('`rate_limited`: too many views are open'),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/browser-viewers/{viewerId}/frame',
    tags: TAGS,
    summary: 'Wait for the next frame of a watched page',
    description:
      authority +
      'Waits a short while for a frame newer than the last one, then answers it as JPEG bytes, or ' +
      '204 when none came. Send the last frame’s `receipt` once it is painted. One request per view ' +
      'at a time.',
    request: {
      params: viewerParams,
      body: jsonBody(
        z
          .object({
            nonce: viewerSecretSchema,
            receipt: viewerSecretSchema
              .optional()
              .describe('The last frame’s `X-Frame-Receipt`, once it is painted.'),
            paint: viewerPaintSchema.optional(),
          })
          .strict()
      ),
    },
    responses: {
      200: {
        description: 'The next frame',
        headers: {
          'X-Frame-Receipt': {
            description: 'Send it back as `receipt` once this frame is painted.',
            schema: { type: 'string' },
          },
          'X-Frame-Metadata': {
            description:
              'JSON: `sequence`, `generation`, `width`, `height`, `byteLength`, and the view’s ' +
              'state as `view`.',
            schema: { type: 'string' },
          },
        },
        content: { 'image/jpeg': { schema: { type: 'string', format: 'binary' } } },
      },
      204: {
        description: 'No new frame yet',
        headers: {
          'X-Viewer-Metadata': {
            description: 'JSON: the view’s state.',
            schema: { type: 'string' },
          },
        },
      },
      ...refusals,
      409: problemResponse('`conflict`: another frame request for this view is still waiting'),
    },
  });
  registry.registerPath({
    method: 'delete',
    path: '/api/browser-viewers/{viewerId}',
    tags: TAGS,
    summary: 'Stop watching a page',
    description: authority + 'Closes this view only. The page and the chat carry on.',
    request: {
      params: viewerParams,
      body: jsonBody(z.object({ nonce: viewerSecretSchema }).strict()),
    },
    responses: { 204: { description: 'Closed' }, ...refusals },
  });
}

/** The person controls: take over, act on the page, hand it back. */
function registerViewerControlsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/browser-viewers/{viewerId}/take-over',
    tags: TAGS,
    summary: 'Take control of a watched page',
    description:
      authority +
      controls +
      'Takes the page from the agent until the person hands it back. The answer’s `control` ' +
      'names the controller and epoch every control after this needs.',
    request: {
      params: viewerParams,
      body: jsonBody(z.object({ nonce: viewerSecretSchema }).strict()),
    },
    responses: metadataResponse,
  });
  registry.registerPath({
    method: 'post',
    path: '/api/browser-viewers/{viewerId}/input',
    tags: TAGS,
    summary: 'Send a pointer, wheel, key, touch or text input',
    description:
      authority +
      controls +
      'Runs one input on the page the person controls. A point outside the page is refused.',
    request: {
      params: viewerParams,
      body: jsonBody(
        viewerOperationSchema
          .extend({ input: browserViewerInputSchema.openapi('BrowserViewerInput') })
          .strict()
      ),
    },
    responses: controlResponse,
  });
  registry.registerPath({
    method: 'post',
    path: '/api/browser-viewers/{viewerId}/hand-back',
    tags: TAGS,
    summary: 'Hand a page back to the agent',
    description:
      authority +
      controls +
      'Ends the person’s control. `resume` lets the agent carry on; `abandon` leaves it paused.',
    request: {
      params: viewerParams,
      body: jsonBody(
        viewerControlRefSchema.extend({ action: z.enum(['resume', 'abandon']) }).strict()
      ),
    },
    responses: metadataResponse,
  });
  registry.registerPath({
    method: 'post',
    path: '/api/browser-viewers/{viewerId}/copies',
    tags: TAGS,
    summary: 'Copy the text selected on a page',
    description:
      authority +
      controls +
      'Answers the selected text as `text`. A password field’s text is never copied.',
    request: { params: viewerParams, body: jsonBody(viewerOperationSchema) },
    responses: controlResponse,
  });
  registry.registerPath({
    method: 'post',
    path: '/api/browser-viewers/{viewerId}/paste',
    tags: TAGS,
    summary: 'Paste text into a page',
    description: authority + controls + 'Types the text where the page’s cursor is.',
    request: {
      params: viewerParams,
      body: jsonBody(viewerOperationSchema.extend({ text: z.string().max(2048) }).strict()),
    },
    responses: controlResponse,
  });
  registry.registerPath({
    method: 'post',
    path: '/api/browser-viewers/{viewerId}/files',
    tags: TAGS,
    summary: 'Give files to a page’s file picker, or cancel it',
    description:
      authority +
      controls +
      'Answers the file picker the page opened, named by its `ticketId`. To give files, send ' +
      'them as multipart (field `files`, at most 10, 25 MB in all) with the operation as JSON in ' +
      'the `X-Viewer-Control` header. To cancel, send JSON with `action: "cancel"`. Files are ' +
      'held in memory only.',
    request: {
      params: viewerParams,
      headers: z.object({
        'x-viewer-control': z
          .string()
          .max(2048)
          .optional()
          .describe('For multipart only: the operation and `ticketId`, as JSON.'),
      }),
      body: {
        required: true,
        content: {
          'multipart/form-data': {
            schema: z.object({
              files: z.array(z.string().openapi({ type: 'string', format: 'binary' })),
            }),
          },
          'application/json': {
            schema: viewerControlRefSchema
              .extend({ action: z.literal('cancel'), ticketId: viewerSecretSchema })
              .strict(),
          },
        },
      },
    },
    responses: {
      ...controlResponse,
      403: problemResponse(
        '`operator_only`, `person_only` or `owner_only`, as on every route here, and also ' +
          '`owner_only` when the `X-Viewer-Control` header is missing, too long or not JSON'
      ),
      429: problemResponse('`rate_limited`: the files are over the size or count limit'),
    },
  });
}

/**
 * Register the browser view routes.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerBrowserViewerOpenApi(registry: OpenAPIRegistry): void {
  registerViewerOpenApi(registry);
  registerViewerControlsOpenApi(registry);
}
