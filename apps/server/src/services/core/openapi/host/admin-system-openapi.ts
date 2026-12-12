/**
 * The host's own lifecycle routes, in the internal part of the API document:
 * reset and restart (`/api/admin`, `routes/admin.ts`). The load gate's waiting
 * line and going on without the shell check are capabilities the mount
 * describes itself (`runtime-doors/this-computer-switches.ts`, DOR-4978).
 * These entries describe what the routes answer; they validate nothing.
 *
 * @module services/core/openapi/host/admin-system-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { problemResponse } from '../problem-openapi.js';

/** Said on every admin route: each ends this process. */
const ADMIN =
  'Ends this server process and starts it again. A device on your network is refused ' +
  '(`not_from_network`). When the desktop app runs this server, every route here answers 409 ' +
  'instead, and the app’s own window does it through the desktop shell. ';

/** The admin refusals every route here shares. */
const adminRefusals = {
  409: problemResponse(
    '`managed_by_desktop`: the desktop app runs this server, so do it in the app'
  ),
  429: problemResponse('`rate_limited`: too many admin requests; try again later'),
};

/** Reset and restart. */
function registerAdminOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/admin/reset-tokens',
    operationId: 'admin.createResetToken',
    tags: ['Admin'],
    summary: 'Get a one-time token to reset DorkOS',
    description:
      'Mints the single-use token `POST /api/admin/resets` needs. It changes and deletes ' +
      'nothing. Only the owner, in the app, at this computer. Limited to 10 in 5 minutes, ' +
      'counted apart from resets and restarts. A device on your network is refused ' +
      '(`not_from_network`).',
    responses: {
      200: {
        description: 'The token. Spend it at once: it expires within minutes',
        content: {
          'application/json': { schema: z.object({ token: z.string() }).strict() },
        },
      },
      403: problemResponse(
        '`operator_only` (not the owner in the app at this computer), or `not_from_network`'
      ),
      ...adminRefusals,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/admin/resets',
    operationId: 'admin.createReset',
    tags: ['Admin'],
    summary: 'Reset DorkOS: delete all its data and restart',
    description:
      ADMIN +
      'Deletes the whole data folder, sign-ins and keys included, after the answer is sent. ' +
      'Only the owner, in the app, at this computer, with a live token from ' +
      '`POST /api/admin/reset-tokens`. Resets and restarts share 3 requests in 5 minutes; a ' +
      'refusal for want of a token is not counted.',
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              confirm: z.literal('reset'),
              token: z.string().describe('A token from `POST /api/admin/reset-tokens`.'),
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description: 'The reset has begun; the server restarts',
        content: { 'application/json': { schema: z.object({ message: z.string() }) } },
      },
      400: problemResponse(
        '`invalid_request`: `confirm` is not `"reset"`; or `malformed_request`: the body could ' +
          'not be read'
      ),
      403: problemResponse(
        '`operator_only` (not the owner in the app at this computer), `forbidden` (the token ' +
          'is missing, wrong, expired or spent; nothing was deleted), or `not_from_network`'
      ),
      ...adminRefusals,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/admin/restart',
    operationId: 'admin.restart',
    tags: ['Admin'],
    summary: 'Restart the DorkOS server',
    description: ADMIN + 'Shares 3 requests in 5 minutes with resets. Deletes nothing.',
    responses: {
      200: {
        description: 'The restart has begun',
        content: { 'application/json': { schema: z.object({ message: z.string() }) } },
      },
      403: problemResponse('`not_from_network`: a device on your network'),
      ...adminRefusals,
    },
  });
}

/**
 * Register the admin hand routes.
 *
 * @param registry - The OpenAPI registry.
 */
export function registerAdminSystemOpenApi(registry: OpenAPIRegistry): void {
  registerAdminOpenApi(registry);
}
