/**
 * The host's own settings in the API document: the settings read. This entry
 * describes what the hand route answers today; it validates nothing (the
 * route in `routes/` does).
 *
 * A front-door write that can wait for "Confirm it's you" gets its 428 from
 * `HELD_WRITES` (`services/core/auth/step-up/front-door-openapi.ts`), not here.
 *
 * @module services/core/openapi/host/host-settings-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { AuthRequiredBodySchema, ServerConfigSchema } from '@dorkos/shared/schemas';

/** The login gate's answer to a read with no sign-in or key. */
const READ_401 = {
  description: 'Login is on and the request carries no sign-in or key: the login gate’s body',
  content: { 'application/json': { schema: AuthRequiredBodySchema } },
};

const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });

/** The settings read. */
function registerSettingsReadsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/config',
    tags: ['Config'],
    summary: 'Read this computer’s settings',
    description:
      'The settings the app shows, with this server’s version and what is running. A few ' +
      'fields describe the caller rather than the server (`isLocalCaller`, ' +
      '`onTrustedConnection`, `callerRoute`), so the answer is never cached. The MCP token is ' +
      'never in it: only `POST /api/config/mcp/reveal-token` shows it. Any caller the login ' +
      'gate lets in may read it.',
    responses: {
      200: {
        description: 'The settings',
        headers: {
          'Cache-Control': {
            description: 'Always `no-store`: part of the answer is about this caller.',
            schema: { type: 'string', enum: ['no-store'] },
          },
        },
        ...json(ServerConfigSchema),
      },
      401: READ_401,
    },
  });
}

/**
 * Register the host settings routes: the settings read.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerHostSettingsOpenApi(registry: OpenAPIRegistry): void {
  registerSettingsReadsOpenApi(registry);
}
