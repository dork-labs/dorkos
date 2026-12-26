/**
 * OpenAPI entries for a mini app's own hand routes under `/api/extensions/{id}`:
 * its code (`bundle`) and the data its server half and its screens keep (`data`,
 * `prefs`) (`routes/extensions.ts`, `routes/extensions-prefs.ts`).
 *
 * These entries describe what the routes answer today; they validate nothing.
 *
 * @module services/core/openapi/extensions/extension-app-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { INTERNAL_ERROR_RESPONSE, problemResponse as error } from '../problem-openapi.js';

const TAGS = ['Extensions'];

const extensionIdParam = z.object({
  id: z.string().describe('The extension id, in lowercase, like `my-extension`.'),
});

/** Any JSON value: what a mini app saved, read back as it was written. */
const AnyJson = z.unknown().describe('Any JSON value the mini app saved.');

const OkSchema = z.object({ ok: z.literal(true) });

const BAD_ID = '`invalid_request`: not a valid extension id';
const NO_SUCH = '`not_found`: no extension by that id is installed';

/** Who may write an extension's data, said once. */
const WRITE_BINDING =
  'Bound to the caller: a write stamped `X-DorkOS-Extension` must name this extension, and with ' +
  'login on it needs the person’s browser session or a verified agent.';

const writeBindingRefusal = error(
  '`forbidden` (stamped by another extension) or `person_only` (login is on, and the caller is ' +
    'neither signed in nor a verified agent)'
);

/** The code, data and screen data of one mini app. */
function registerAppDataOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/bundle',
    tags: TAGS,
    summary: 'Load a mini app’s compiled code',
    description:
      'The compiled JavaScript module the app loads for this mini app. Only an extension that has ' +
      'compiled is served. Its step-up risk is noted before the code is served, so nothing is ' +
      'served when that note cannot be kept. Never cached.',
    request: { params: extensionIdParam },
    responses: {
      200: {
        description: 'The module',
        headers: {
          'Cache-Control': { description: 'Always `no-store`.', schema: { type: 'string' } },
        },
        content: { 'application/javascript': { schema: z.string() } },
      },
      400: error(BAD_ID),
      404: error('`not_found`: no compiled code for this extension'),
      500: INTERNAL_ERROR_RESPONSE,
      503: error('`temporarily_unavailable`: the extension could not be loaded; try again'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/data',
    tags: TAGS,
    summary: 'Read the data a mini app’s server half keeps',
    description:
      'The JSON its server half saved (`ctx.storage`), as written. `204` when it has saved nothing.',
    request: { params: extensionIdParam },
    responses: {
      200: { description: 'The saved data', content: { 'application/json': { schema: AnyJson } } },
      204: { description: 'Nothing saved yet' },
      400: error(BAD_ID),
      404: error(NO_SUCH),
      500: INTERNAL_ERROR_RESPONSE,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/extensions/{id}/data',
    tags: TAGS,
    summary: 'Save the data a mini app’s server half keeps',
    description:
      'Replaces it with the JSON body. Writes no Activity entry: extension code calls it as often ' +
      `as it likes. ${WRITE_BINDING}`,
    request: {
      params: extensionIdParam,
      body: { content: { 'application/json': { schema: AnyJson } } },
    },
    responses: {
      200: { description: 'Saved', content: { 'application/json': { schema: OkSchema } } },
      400: error(`${BAD_ID}, or the body is not JSON (\`malformed_request\`)`),
      403: writeBindingRefusal,
      404: error(NO_SUCH),
      413: { $ref: '#/components/responses/RequestTooLargeProblem' },
      500: INTERNAL_ERROR_RESPONSE,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/prefs',
    tags: TAGS,
    summary: 'Read the data a mini app’s screens keep',
    description:
      'What `api.loadData()` reads inside the mini app’s frame: its own file, kept apart from the ' +
      'data its server half keeps. `204` when it has saved nothing.',
    request: { params: extensionIdParam },
    responses: {
      200: { description: 'The saved data', content: { 'application/json': { schema: AnyJson } } },
      204: { description: 'Nothing saved yet' },
      400: error(BAD_ID),
      404: error(NO_SUCH),
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/extensions/{id}/prefs',
    tags: TAGS,
    summary: 'Save the data a mini app’s screens keep',
    description:
      'What `api.saveData()` calls inside the mini app’s frame. Replaces the saved data with the ' +
      `JSON body, up to 512 KB. ${WRITE_BINDING}`,
    request: {
      params: extensionIdParam,
      body: { content: { 'application/json': { schema: AnyJson } } },
    },
    responses: {
      200: { description: 'Saved', content: { 'application/json': { schema: OkSchema } } },
      400: error(`${BAD_ID}, or no JSON body was sent`),
      403: writeBindingRefusal,
      404: error(NO_SUCH),
      413: error('`request_too_large`: over 512 KB'),
      500: error('`internal_error`: the data could not be saved; try again'),
    },
  });
}

/**
 * Register a mini app's own hand routes: its code and its data.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerExtensionAppOpenApi(registry: OpenAPIRegistry): void {
  registerAppDataOpenApi(registry);
}
