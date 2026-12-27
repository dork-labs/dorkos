/**
 * Opening a terminal (`POST /api/terminal`, `routes/terminal.ts`), in the
 * internal part of the API document. The entry describes what the route
 * answers today; it validates nothing. Closing one is `terminal.close` on the
 * capability mount, and the bytes ride the WebSocket at
 * `GET /api/terminal/{id}/socket`.
 *
 * @module services/core/openapi/host/terminal-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  CreateTerminalRequestSchema,
  CreateTerminalResponseSchema,
} from '@dorkos/shared/terminal-schemas';
import { problemResponse } from '../problem-openapi.js';

/**
 * Register the terminal's REST route.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerTerminalOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/terminal',
    tags: ['Terminal'],
    summary: 'Open a terminal in a folder',
    description:
      'Starts a shell in `cwd` and answers its `id`. Attach to it with the WebSocket at ' +
      '`/api/terminal/{id}/socket`. Signing out the sign-in that opened it closes it. An API ' +
      'key needs Full autonomy to open one, and lowering its level closes the ones it opened. ' +
      'Served only where this computer runs terminals, and never to a sign-in on your network.',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: CreateTerminalRequestSchema } },
      },
    },
    responses: {
      201: {
        description: 'Open',
        content: { 'application/json': { schema: CreateTerminalResponseSchema } },
      },
      400: problemResponse(
        '`invalid_request`: the body failed its checks, or the folder’s path has a character ' +
          'paths can’t hold'
      ),
      403: problemResponse(
        '`outside_boundary` (the folder is outside the ones DorkOS may use), `forbidden` ' +
          '(DorkOS may not read the folder, or the API key is below Full autonomy) or ' +
          '`not_from_network` (a sign-in on your network)'
      ),
      429: problemResponse('`terminal_limit`: too many terminals are open; close one first'),
      500: problemResponse('`internal_error`: the shell could not start'),
    },
  });
}
