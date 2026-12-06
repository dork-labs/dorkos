/**
 * The host's own settings in the API document: the person's own tunnel, DorkOS
 * managed remote access, the settings read, an agent folder's MCP servers, the
 * switches on an MCP server every agent gets, agent templates and one
 * workspace. These entries describe what the hand routes answer today; they
 * validate nothing (the routes in `routes/` do).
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
import {
  GlobalMcpServerPatchSchema,
  GlobalMcpServerViewSchema,
} from '@dorkos/shared/global-mcp-schemas';
import { TemplateEntrySchema } from '@dorkos/shared/template-catalog';
import { WorkspaceSchema } from '@dorkos/shared/workspace';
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

/** DorkOS managed remote access: closing it now, and withdrawing it. */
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
  registry.registerPath({
    method: 'post',
    path: '/api/remote-access/withdraw',
    tags: ['Access'],
    summary: 'Withdraw managed remote access',
    description:
      'Turns managed remote access off here and asks DorkOS Cloud to forget this computer. Only ' +
      'the install’s owner, using the app at this computer or over an encrypted link, may ' +
      'withdraw it: never an agent, an approval token or an API key. It works with login or ' +
      'Cloud down. Answers once the local part is done; Cloud’s answer arrives on ' +
      '`GET /api/events` as `tunnel_status`. ' +
      NOT_FROM_NETWORK,
    responses: {
      200: {
        description: 'The remote access report after withdrawing',
        ...json(RemoteAccessReportSchema),
      },
      401: WRITE_401,
      403: error(
        'Refused: no signed-in person while login is on, or an agent or approval token ' +
          '(`person_only`); not at this computer and not on an encrypted link, or not the ' +
          'owner using the app (`operator_only`); or from another device on your network over ' +
          'plain `http` (`not_from_network`)'
      ),
    },
  });
}

/** The settings read, and one agent folder's MCP servers. */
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
  registry.registerPath({
    method: 'get',
    path: '/api/mcp-config',
    tags: ['Mcp'],
    summary: 'List an agent folder’s MCP servers',
    description:
      'The MCP servers one runtime has for a folder: live from the runtime when it reports ' +
      'them, otherwise from the folder’s `.mcp.json` for Claude Code, and none for any other ' +
      'runtime. Any caller the login gate lets in may read it, for a folder inside the ones ' +
      'DorkOS may use.',
    request: {
      query: z.object({
        path: z.string().min(1).describe('The agent folder, an absolute path.'),
        runtime: z
          .string()
          .min(1)
          .optional()
          .describe(
            'The runtime to ask, such as `claude-code`. The default runtime when left out.'
          ),
      }),
    },
    responses: {
      200: {
        description: 'The folder’s MCP servers',
        ...json(
          z.object({
            servers: z.array(
              z.object({
                name: z.string(),
                type: z.enum(['stdio', 'sse', 'http']),
                status: z
                  .enum(['connected', 'failed', 'needs-auth', 'pending', 'disabled'])
                  .optional()
                  .describe('Left out when the list comes from `.mcp.json`.'),
                error: z.string().optional().describe('Why it failed, when it did.'),
                scope: z
                  .string()
                  .optional()
                  .describe('Where it is set up, such as `project` or `user`.'),
              })
            ),
          })
        ),
      },
      400: error('No `path`, or no runtime by that name (`invalid_request`)'),
      401: READ_401,
      403: error(
        'The folder is outside the ones DorkOS may use (`outside_boundary`) or can’t be read ' +
          '(`forbidden`)'
      ),
      500: error('The folder’s MCP servers could not be read (`internal_error`)'),
    },
  });
}

/** Turning an MCP server every agent gets on or off, or changing who skips it. */
function registerGlobalMcpPatchOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'patch',
    path: '/api/mcp-servers/{name}',
    tags: ['Mcp'],
    summary: 'Turn an MCP server every agent gets on or off',
    description:
      'Changes one or both switches of a server every agent gets: `enabled`, and the agents it ' +
      'skips. Only the install’s owner, using the app at this computer or over an encrypted ' +
      'link, may change them: never an agent or an API key. Once there is an owner, a ' +
      'change that lets more agents run the server waits for "Confirm it’s you" (428); ' +
      'turning it off or keeping an agent from it answers at once. Secret values never come ' +
      'back. ' +
      NOT_FROM_NETWORK,
    request: {
      params: z.object({ name: z.string().min(1).describe('The server’s name.') }),
      body: {
        required: true,
        content: { 'application/json': { schema: GlobalMcpServerPatchSchema } },
      },
    },
    responses: {
      200: { description: 'The server as it is now', ...json(GlobalMcpServerViewSchema) },
      400: error('Nothing to change, or anything besides the two switches (`invalid_request`)'),
      401: WRITE_401,
      403: error(
        'Not the owner using the app at this computer or over an encrypted link ' +
          '(`operator_only`); a change that waits for confirming from a caller with no browser ' +
          'sign-in (`person_only`); or from another device on your network over plain `http` ' +
          '(`not_from_network`)'
      ),
      404: error('No server by that name (`not_found`)'),
      503: error(
        'The saved servers could not be read, so nothing changed (`temporarily_unavailable`)'
      ),
    },
  });
}

/** Adding and removing a user agent template. */
function registerTemplateWritesOpenApi(registry: OpenAPIRegistry): void {
  const templateFields = TemplateEntrySchema.omit({ builtin: true });
  registry.registerPath({
    method: 'post',
    path: '/api/templates',
    tags: ['Templates'],
    summary: 'Add an agent template',
    description:
      'Adds a template of your own to the catalog `GET /api/templates` lists. Its id may not be ' +
      'a built-in template’s or one already added. Any caller the login gate lets in may add ' +
      'one. ' +
      NOT_FROM_NETWORK,
    request: {
      body: { required: true, content: { 'application/json': { schema: templateFields } } },
    },
    responses: {
      201: { description: 'The template as saved', ...json(TemplateEntrySchema) },
      400: { $ref: '#/components/responses/ValidationProblem' },
      401: WRITE_401,
      403: error('From another device on your network over plain `http` (`not_from_network`)'),
      409: error('A built-in or added template already has that id (`conflict`)'),
      500: error('The template could not be saved (`internal_error`)'),
    },
  });
  registry.registerPath({
    method: 'delete',
    path: '/api/templates/{id}',
    tags: ['Templates'],
    summary: 'Remove an agent template',
    description:
      'Removes a template you added. Built-in templates stay. Any caller the login gate lets in ' +
      'may remove one. ' +
      NOT_FROM_NETWORK,
    request: { params: z.object({ id: z.string().describe('The template’s id.') }) },
    responses: {
      200: {
        description: 'Removed',
        ...json(z.object({ deleted: z.string().describe('The removed template’s id.') })),
      },
      401: WRITE_401,
      403: error(
        'A built-in template (`forbidden`), or from another device on your network over plain ' +
          '`http` (`not_from_network`)'
      ),
      404: error('No template you added has that id (`not_found`)'),
      500: error('The template could not be removed (`internal_error`)'),
    },
  });
}

/** Reading one workspace, by its id or by a path inside it. */
function registerWorkspaceReadsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/workspaces/lookup',
    tags: ['Workspaces'],
    summary: 'Find the workspace that holds a path',
    description:
      'The workspace whose folder holds an absolute path, such as a chat’s folder, or `null` ' +
      'when none does. Any caller the login gate lets in may read it.',
    request: {
      query: z.object({ path: z.string().min(1).describe('An absolute path.') }),
    },
    responses: {
      200: {
        description: 'The workspace, or `null`',
        ...json(z.object({ workspace: WorkspaceSchema.nullable() })),
      },
      400: { $ref: '#/components/responses/ValidationProblem' },
      401: READ_401,
      500: error('The workspaces could not be read (`internal_error`)'),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/workspaces/{id}',
    tags: ['Workspaces'],
    summary: 'Read one workspace',
    description: 'One workspace by its id. Any caller the login gate lets in may read it.',
    request: { params: z.object({ id: z.string().describe('The workspace’s id.') }) },
    responses: {
      200: { description: 'The workspace', ...json(WorkspaceSchema) },
      401: READ_401,
      404: error('No workspace has that id (`not_found`)'),
      500: error('The workspaces could not be read (`internal_error`)'),
    },
  });
}

/**
 * Register the host settings routes: the own tunnel, managed remote access, the
 * settings read, an agent folder's MCP servers, an MCP server's switches,
 * template writes and the workspace reads.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerHostSettingsOpenApi(registry: OpenAPIRegistry): void {
  registerTunnelOpenApi(registry);
  registerRemoteAccessOpenApi(registry);
  registerSettingsReadsOpenApi(registry);
  registerGlobalMcpPatchOpenApi(registry);
  registerTemplateWritesOpenApi(registry);
  registerWorkspaceReadsOpenApi(registry);
}
