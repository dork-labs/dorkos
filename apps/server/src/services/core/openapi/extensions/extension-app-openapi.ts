/**
 * The OpenAPI entry for a mini app's code, `GET /api/extensions/{id}/bundle`
 * (`routes/extensions.ts`). It describes what the route answers; it validates nothing.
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

const BAD_ID = '`invalid_request`: not a valid extension id';
/**
 * Register a mini app's own hand route: its code.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerExtensionAppOpenApi(registry: OpenAPIRegistry): void {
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

  // Reading and saving `data` and `prefs` are capabilities, described by the mount (DOR-4978).
}
