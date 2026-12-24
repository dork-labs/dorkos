/**
 * The host's own settings in the API document: the person's own tunnel, DorkOS
 * managed remote access and the settings read. These entries
 * describe what the hand routes answer today; they validate nothing (the
 * routes in `routes/` do).
 *
 * A front-door write that can wait for "Confirm it's you" gets its 428 from
 * `HELD_WRITES` (`services/core/auth/step-up/front-door-openapi.ts`), not here.
 *
 * @module services/core/openapi/host/host-settings-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  AuthRequiredBodySchema,
  RemoteAccessReportSchema,
  ServerConfigSchema,
  TunnelStatusSchema,
} from '@dorkos/shared/schemas';
import { PROBLEM_CONTENT_TYPE, ProblemSchema } from '@dorkos/shared/problem';
import { problemResponse as error } from '../problem-openapi.js';

/** The login gate's answer to a read with no sign-in or key. */
const READ_401 = {
  description: 'Login is on and the request carries no sign-in or key: the login gate’s body',
  content: { 'application/json': { schema: AuthRequiredBodySchema } },
};

/** The login gate's answer to a write, or the app's cue to confirm it's you first. */
const WRITE_401 = {
  description:
    'Login is on and the request carries no sign-in or key (the login gate’s body); or the app ' +
    'at this computer has no sign-in yet and must confirm it’s you first ' +
    '(`person_session_required`, a problem document)',
  content: {
    'application/json': { schema: AuthRequiredBodySchema },
    [PROBLEM_CONTENT_TYPE]: { schema: ProblemSchema },
  },
};

/** Writes to how DorkOS is reached are refused over plain `http` from the network. */
const NOT_FROM_NETWORK =
  'A request over plain `http` from another device on your network is refused ' +
  '(`not_from_network`). ';

const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });

/** The person's own tunnel: its status, and turning it off. */
function registerTunnelOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/tunnel/status',
    tags: ['Access'],
    summary: 'Read your own tunnel’s status',
    description:
      'Whether your own tunnel is on, connected or reconnecting, its public address, and ' +
      'which kind of forwarding runs. The person, or a program holding one of their keys, may ' +
      'read it; a caller presenting an agent identity may not. Live changes arrive on ' +
      '`GET /api/events` as `tunnel_status`, to the same callers.',
    responses: {
      200: { description: 'The tunnel’s status', ...json(TunnelStatusSchema) },
      401: READ_401,
      403: error('The caller presents an agent identity (`person_only`)'),
    },
  });
  registry.registerPath({
    method: 'delete',
    path: '/api/tunnel',
    tags: ['Access'],
    summary: 'Turn off your own tunnel',
    description:
      'Stops your own tunnel and saves it as off. Any caller the login gate lets in may turn it ' +
      'off, agents included: turning it off only narrows who can reach this computer. It never ' +
      'touches DorkOS managed remote access, which has its own close. ' +
      NOT_FROM_NETWORK,
    responses: {
      200: { description: 'The tunnel is off', ...json(z.object({ ok: z.literal(true) })) },
      401: WRITE_401,
      403: error('From another device on your network over plain `http` (`not_from_network`)'),
      500: error(
        'The tunnel did not stop cleanly, so DorkOS can’t tell whether it is still on ' +
          '(`internal_error`)'
      ),
    },
  });
}

/** DorkOS managed remote access: closing it now. Withdrawing is `remote-access.withdraw`. */
function registerRemoteAccessOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/remote-access/closures',
    tags: ['Access'],
    summary: 'Close managed remote access now',
    description:
      'Closes DorkOS managed remote access at once: new requests are refused, and requests ' +
      'already running get a short time to finish. It changes no choice and no consent, so it ' +
      'may be opened again later. Any caller the login gate lets in may close it, agents ' +
      'included: closing only narrows who can reach this computer. ' +
      NOT_FROM_NETWORK +
      'Answers the full remote access report.',
    responses: {
      200: {
        description: 'The remote access report after closing',
        ...json(RemoteAccessReportSchema),
      },
      401: WRITE_401,
      403: error('From another device on your network over plain `http` (`not_from_network`)'),
    },
  });
}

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
 * Register the host settings routes: the own tunnel, managed remote access and the
 * settings read.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerHostSettingsOpenApi(registry: OpenAPIRegistry): void {
  registerTunnelOpenApi(registry);
  registerRemoteAccessOpenApi(registry);
  registerSettingsReadsOpenApi(registry);
}
