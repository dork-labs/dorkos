/**
 * OpenAPI entries for a mini app's own hand routes under `/api/extensions/{id}`:
 * its code (`bundle`), the data its server half and its screens keep (`data`,
 * `prefs`), starting its server half, turning it off, taking back its yes to
 * run, and moving it out of an agent's folder (`routes/extensions.ts`,
 * `routes/extensions-prefs.ts`, `routes/extensions-approval.ts`,
 * `routes/extensions-step-up.ts`).
 *
 * These entries describe what the routes answer today; they validate nothing.
 *
 * @module services/core/openapi/extensions/extension-app-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { ExtensionListItemSchema } from '@dorkos/shared/extension-list-schemas';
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
const FROM_THE_NETWORK = '`not_from_network` (sent from another device on your network)';

/** The person bar these lifecycle writes run, said once. */
const PERSON_BAR =
  'Behind the person bar: a page from another site, an agent or an approval token is refused, ' +
  'and with login on so is a caller without the person’s browser session. Refused from another ' +
  'device on your network.';

/** Who may write an extension's data, said once. */
const WRITE_BINDING =
  'Bound to the caller: a write stamped `X-DorkOS-Extension` must name this extension, and with ' +
  'login on it needs the person’s browser session or a verified agent.';

const personBarRefusal = error(
  `\`person_only\` (not a person, or not signed in while login is on) or ${FROM_THE_NETWORK}`
);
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

/** Starting, stopping and moving one mini app. */
function registerAppLifecycleOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'delete',
    path: '/api/extensions/{id}/enabled',
    operationId: 'extensions.disable_extension',
    tags: TAGS,
    summary: 'Turn an extension off',
    description:
      'Turns it off on every open window at once, and records it in Activity. An extension that ' +
      `ships with DorkOS and is required stays on. ${PERSON_BAR}`,
    request: { params: extensionIdParam },
    responses: {
      200: {
        description: 'Turned off; the updated extension record',
        content: {
          'application/json': {
            schema: z.object({ extension: ExtensionListItemSchema, reloadRequired: z.boolean() }),
          },
        },
      },
      400: error(BAD_ID),
      403: personBarRefusal,
      404: error(NO_SUCH),
      409: error('`conflict`: the extension is required, so it stays on'),
      500: error('`internal_error`: it could not be turned off; try again'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/extensions/{id}/init-server',
    operationId: 'extensions.init_server',
    tags: TAGS,
    summary: 'Start an extension’s server half',
    description:
      'The app asks this for every extension with a server half when a page loads. Asking again ' +
      'is not a restart: one already running from the same source is left alone. The yes to run ' +
      'code is checked here as everywhere server code starts. Refused from another device on ' +
      'your network.',
    request: { params: extensionIdParam },
    responses: {
      200: { description: 'Running', content: { 'application/json': { schema: OkSchema } } },
      400: error(BAD_ID),
      403: error(FROM_THE_NETWORK),
      404: error(NO_SUCH),
      500: error('`internal_error`: the server half could not be started; try again'),
      502: error('`upstream_unavailable`: its server half did not start'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/extensions/{id}/run-approval',
    operationId: 'extensions.revoke_run_approval',
    tags: TAGS,
    summary: 'Take back the yes to run an extension’s code',
    description:
      'Withdraws the approval `PUT` gave and stops its server code at once, on every open window. ' +
      `Recorded in Activity. There is no MCP tool for this. ${PERSON_BAR}`,
    request: { params: extensionIdParam },
    responses: {
      200: {
        description: 'Stopped; the updated extension record',
        content: {
          'application/json': { schema: z.object({ extension: ExtensionListItemSchema }) },
        },
      },
      400: error(BAD_ID),
      403: personBarRefusal,
      404: error(NO_SUCH),
      409: error('`conflict`: the extension ships with DorkOS; turn it off instead'),
      500: error('`internal_error`: it could not be stopped; try again'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/extensions/{id}/move-out',
    tags: TAGS,
    summary: 'Move a mini app out of an agent’s folder',
    description:
      'Copies a mini app that keeps "Confirm it’s you" off because it sits in an agent’s folder ' +
      'into DorkOS’s own folder, checks the copy, and removes the original. The moved copy is not ' +
      'trusted again: it waits for a person’s yes. One that came with a plugin or a dev link, or ' +
      `ships with DorkOS, stays where it is. Recorded in Activity. ${PERSON_BAR}`,
    request: { params: extensionIdParam },
    responses: {
      200: {
        description: 'Moved',
        content: {
          'application/json': {
            schema: z.object({
              ok: z.literal(true),
              movedTo: z.string().describe('The folder it now lives in.'),
            }),
          },
        },
      },
      400: error(BAD_ID),
      403: personBarRefusal,
      409: error(
        '`conflict`: it is not in an agent’s folder, came with a plugin, holds a link, a mini app ' +
          'by that name is already in DorkOS’s folder, or it changed while moving (`detail` says which)'
      ),
      500: error('`internal_error`: the move failed; nothing moved'),
    },
  });
}

/**
 * Register a mini app's own hand routes: its code, its data, and its lifecycle.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerExtensionAppOpenApi(registry: OpenAPIRegistry): void {
  registerAppDataOpenApi(registry);
  registerAppLifecycleOpenApi(registry);
}
