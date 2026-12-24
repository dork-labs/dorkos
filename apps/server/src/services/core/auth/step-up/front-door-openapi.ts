/** Document the shared 428 ceremony on every front-door write that can hold. */
import type { OpenAPIRegistry, RouteConfig } from '@asteasolutions/zod-to-openapi';
import {
  StepUpRequiredBodySchema,
  HeldStepUpViewSchema,
  StepUpPasswordBodySchema,
  StepUpChangePasswordBodySchema,
  StepUpConfirmedBodySchema,
} from '@dorkos/shared/step-up';
import { z } from 'zod';
import { CommunityShortNameSchema } from '@dork-labs/cloud-api';
import { DoeInferenceConfigSchema } from '@dorkos/shared/config-schema';
import { AdapterTestRequestSchema } from '@dorkos/shared/relay-schemas';

import { problemResponse } from '../../openapi/problem-openapi.js';

const AUTH_WRITES = [
  'api-key/create',
  'api-key/update',
  'revoke-session',
  'revoke-other-sessions',
  'revoke-sessions',
] as const;

/**
 * Guarded route keys, checked against the front-door census.
 *
 * @internal Exported for testing.
 */
export const HELD_WRITES = new Set([
  ...AUTH_WRITES.map((path) => `post /api/auth/${path}`),
  'post /api/remote-access/enrolment',
  'post /api/remote-access/mode',
  'put /api/tunnel',
  'post /api/lan-access',
  'patch /api/config',
  'post /api/config/mcp/reveal-token',
  'post /api/config/mcp/rotate-token',
  // Confirm-first capabilities' routes (`heartbeat.choose_triage_credits`, and adding or
  // replacing an MCP server every agent gets, DOR-4978): their 428 is added here too.
  'put /api/heartbeats/triage-credits',
  'post /api/mcp-servers',
  // A person's undo of a package update (DOR-4852).
  'post /api/marketplace/packages/{name}/reversal',
  'put /api/mcp-servers/{name}',
  // Letting more agents run one of them holds mid-write (`mcp.set_global_server_access`).
  'patch /api/mcp-servers/{name}',
  // Adding a place usage data goes, sending to one more widely, and dorkos.ai again (DOR-5000).
  'post /api/telemetry-destinations',
  'patch /api/telemetry-destinations/{id}',
  'put /api/telemetry-destinations/built-in',
  // Turning a stored "no" to linking usage data back on (DOR-5723).
  'put /api/telemetry-account-link',
  // Making a program, and giving one more (DOR-5313).
  'post /api/programs',
  'patch /api/programs/{programId}',
  // Removing a chat connection, and widening a chat route (A1 ruling R6, DOR-4978).
  'delete /api/relay/adapters/{id}',
  'post /api/relay/bindings/widenings',
  'post /api/tasks',
  'patch /api/tasks/{id}',
  'patch /api/mesh/agents/{id}',
  'post /api/session-relay/hub-link',
  'patch /api/session-relay/level',
  'post /api/session-relay/resume',
  'post /api/session-relay/passkeys/options',
  'post /api/extensions/trusted-sources',
  'post /api/cloud/link-flows',
  'post /api/cloud/billing/{page}',
  'post /api/cloud/account/exports',
  'post /api/cloud/account/deletion',
  'post /api/cloud/seats/{seatId}/assign',
  'put /api/cloud/credits/default',
  'post /api/cloud/communities',
  'post /api/cloud/communities/moves',
  'put /api/cloud/communities/moves/{moveId}/file',
  'post /api/cloud/communities/{communityId}/claim-link',
  'post /api/cloud/communities/{communityId}/keep',
  'post /api/cloud/communities/{communityId}/restorations',
  'delete /api/devices/sessions/{id}',
  'delete /api/devices/sessions',
  // Adding or removing a sign-in check (DOR-3647).
  'post /api/owner-factors/passkeys/options',
  'post /api/owner-factors/authenticator-setups',
  'delete /api/owner-factors/{id}',
  // A raise, or an Undo, of what agents may do; lowering answers at once.
  'put /api/permissions/preset',
  'patch /api/permissions/defaults',
  'patch /api/agents/{agentId}/permissions',
  'post /api/permissions/history/{eventId}/reversal',
  // Marking an agent as one the owner made; unmarking answers at once.
  'put /api/agents/{agentId}/owner-made',
  'post /api/permissions/owner-made/answer',
  'post /api/permissions/owner-made/moved',
  // Trusting a source; removing one answers at once.
  'post /api/permissions/trusted-sources',
  // A looser Outside text stop; a stricter one answers at once.
  'put /api/permissions/outside-text',
  'put /api/agents/{agentId}/permissions/outside-text',
  'put /api/extensions/{id}/enabled',
  // Raising or removing the limit; lowering it answers at once.
  'put /api/community-connections/{ref}/teammate-spend',
  // DOR-4355 M3: raises only; the reverse of each answers at once. Routes with no
  // documented operation yet are held in code and covered by their own tests.
  'put /api/connectors/providers/{provider}/credential',
  'post /api/connectors/reviews/{reviewRequestId}/decision',
  'delete /api/connectors/connections/{connectionId}/exclusions/{agentId}',
  'post /api/connectors/reconciliation/revisions',
  'post /api/connectors/connections',
  'post /api/connectors/connections/{connectionId}/reconnect',
  'post /api/connectors/connections/{connectionId}/resume',
  'post /api/connectors/connections/{connectionId}/events/subscriptions',
  'put /api/connectors/connections/{connectionId}/events/source',
  'post /api/connectors/access-changes/{changeId}/reversal',
  // DOR-4794: turning writes back on; turning it off answers at once.
  'put /api/connectors/connections/{connectionId}/writes-back',
  // DOR-5645: letting one agent change an app without asking; taking it back answers at once.
  'put /api/connectors/connections/{connectionId}/agent-allowances/{agentId}',
  'post /api/marketplace/packages/{name}/install',
  'post /api/marketplace/packages/{name}/keep-files',
  'post /api/marketplace/updates',
  'post /api/marketplace/dev-links',
  'post /api/marketplace/held-back/{name}/decision',
  'post /api/marketplace/sources',
  'post /api/shapes/{name}/applications',
  'post /api/relay/unclaimed-chats/{id}/binding',
  // DOR-4355 M3, Security's census nit: every held M3 route documents its 428.
  'post /api/connectors/agent-requests/{requestId}/decision',
  'post /api/connectors/agent-requests/{requestId}/authentication-flows',
  'post /api/connectors/mini-app-access/decision',
  'post /api/workspaces',
  'delete /api/workspaces/{id}',
  'post /api/tasks/{id}/approve-file',
  'post /api/tasks/{id}/connector-reads',
  'post /api/tasks/{id}/undo-agent-mode',
  'post /api/runtimes/opencode/openrouter/key',
  'post /api/runtimes/opencode/openrouter/oauth-flows',
  'post /api/runtimes/opencode/provider/credential',
  'post /api/runtimes/{type}/credential',
  'put /api/runtimes/claude-code/project-accounts',
  'put /api/runtimes/claude-code/accounts/{id}/only-projects',
  'put /api/runtimes/claude-code/accounts/{id}/no-auto-move',
  'put /api/runtimes/claude-code/accounts/{id}/agents-may-pick',
  'post /api/community-connections',
  'put /api/community-connections/{ref}/wake-agents-from',
  'put /api/community-connections/{ref}/answer-in',
  'put /api/canvas/docs/{id}/routes/{routeId}/grant',
  'put /api/extensions/{id}/secrets/{key}',
  'post /api/relay/adapters/config-tests',
  'post /api/relay/adapters',
  'patch /api/relay/adapters/{id}/config',
  'put /api/relay/adapters/{id}/enabled',
  // Main's DOR-4204 spending routes: raising the limit, or lowering a price, holds.
  'put /api/connectors/spending/limit',
  'put /api/connectors/spending/prices/{toolkit}',
]);

/** The names a generated client calls the held writes documented only here by. */
const HELD_OPERATION_IDS: Readonly<Record<string, string>> = {
  'put /api/tunnel': 'tunnel.open_tunnel',
  'put /api/extensions/{id}/enabled': 'extensions.enable_extension',
  'post /api/runtimes/opencode/openrouter/oauth-flows': 'runtimes.start_openrouter_sign_in',
  'post /api/relay/adapters/config-tests': 'relay.test_adapter_config',
  'put /api/relay/adapters/{id}/enabled': 'relay.enable_adapter',
  'put /api/cloud/communities/moves/{moveId}/file': 'cloud.send_move_file',
};

/**
 * The bodies the connection and key routes read (`routes/relay-adapter-setting-routes.ts`,
 * `routes/runtimes.ts`,
 * `routes/runtimes-doe-setup.ts`), documented as they are sent. The key bodies
 * mirror the routes' own schemas, which the routes keep.
 */
const READ_BODIES: Readonly<Record<string, z.ZodType>> = {
  '/api/relay/adapters/config-tests': AdapterTestRequestSchema,
  '/api/runtimes/opencode/openrouter/key': z.object({ key: z.string().min(1) }),
  '/api/runtimes/opencode/provider/credential': z.object({
    providerId: z.string().min(1),
    secret: z.string().describe('Empty keeps the saved key and changes only the address.'),
    baseURL: z.string().nullable().optional(),
  }),
  '/api/runtimes/{type}/credential': z.object({
    secret: z.string().min(1),
    inference: DoeInferenceConfigSchema.optional().describe(
      'The model settings. `doe` needs them and takes nothing else; other runtimes ignore them.'
    ),
  }),
};

/** Bodies for newly documented native writes; auth and the general patch validate flexible JSON. */
function nativeBody(path: string): z.ZodType {
  const read = READ_BODIES[path];
  if (read) return read;
  if (path === '/api/remote-access/mode')
    return z.object({ mode: z.enum(['off', 'byo', 'managed']) });
  if (path === '/api/lan-access') return z.object({ enabled: z.boolean() });
  if (path === '/api/cloud/credits/default')
    return z.object({ runtime: z.string().min(1), useCredits: z.boolean() });
  if (path === '/api/auth/revoke-session') return z.object({ token: z.string() });
  if (path.endsWith('/teammate-spend'))
    return z.object({ monthlyLimitUsd: z.number().positive().nullable() });
  if (path === '/api/config' || path.startsWith('/api/auth/api-key/'))
    return z.record(z.string(), z.unknown());
  return z.object({});
}

/** Add the same shared response to registered writes, without duplicating their schemas. */
export function documentFrontDoorStepUps(registry: OpenAPIRegistry): void {
  const registered = new Set(
    registry.definitions
      .filter((definition) => definition.type === 'route')
      .map((definition) => `${definition.route.method} ${definition.route.path.replace(/\/$/, '')}`)
  );
  documentCeremonyRoutes(registry, registered);
  // Fill gaps for routes previously absent from the main API document. Existing
  // registered bodies remain authoritative; Better Auth validates its own bodies.
  for (const key of HELD_WRITES) {
    if (registered.has(key)) continue;
    const [method, path] = key.split(' ') as [RouteConfig['method'], string];
    const params = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => [match[1]!, z.string()]);
    const binary = path === '/api/cloud/communities/moves';
    const operationId = HELD_OPERATION_IDS[key];
    registry.registerPath({
      method,
      path,
      ...(operationId ? { operationId } : {}),
      tags: [path.startsWith('/api/auth/') ? 'Auth' : 'Access'],
      summary: 'Confirm a lasting access or account change',
      description:
        'The owner confirms this action in the app before it changes access or account data. Narrowing and signing out your own device stay immediate. Hubs keep their existing owner flow.',
      request: {
        ...(params.length ? { params: z.object(Object.fromEntries(params)) } : {}),
        ...(binary
          ? {
              query: z.object({
                idempotencyKey: z.string().min(1).max(200),
                name: z.string().trim().min(1).max(80),
                shortName: CommunityShortNameSchema.optional(),
              }),
            }
          : {}),
        body: {
          // The archive is raw bytes; the docs site renders only the generic binary type.
          content: binary
            ? { 'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) } }
            : { 'application/json': { schema: nativeBody(path) } },
        },
      },
      responses: {
        200: {
          description: 'The action completed',
          content: { 'application/json': { schema: z.unknown() } },
        },
        403: problemResponse(
          path.startsWith('/api/auth/')
            ? 'This caller cannot change access here. DorkOS’s own refusal is a problem document; Better Auth may still answer its own `{ message, code }` after it'
            : 'This caller cannot change access here'
        ),
      },
    });
  }
  for (const definition of registry.definitions) {
    if (definition.type !== 'route') continue;
    const route = definition.route;
    if (!HELD_WRITES.has(`${route.method} ${route.path.replace(/\/$/, '')}`)) continue;
    // What `holdForStepUp` (`routes/step-up-guard.ts`) actually sends: the
    // step-up body as plain JSON with `Cache-Control: no-store`. It stays the
    // named `StepUpRequired` component, not a problem document, though
    // `step_up_required` is on the problem code list: every held write and
    // its readers share that one shape (DOR-4979).
    route.responses[428] = {
      description:
        'Confirm this action in the app. Complete /api/step-up/{heldActionId}/password from the same signed-in browser. Nothing has changed yet. Narrowing and signing out your own device stay immediate. This answer is the step-up body below as `application/json`, not an `application/problem+json` document; read `heldActionId` and `requestCode` from it.',
      headers: {
        'Cache-Control': {
          description: 'Always `no-store`: the held action is for this request only.',
          schema: { type: 'string', enum: ['no-store'] },
        },
      },
      content: { 'application/json': { schema: StepUpRequiredBodySchema } },
    };
  }
}

/** A held action this caller may not see or answer. */
const NOT_THIS_BROWSER = problemResponse(
  'Not the app’s own page or a program (`person_only`), or another browser held it ' +
    '(`held_by_another_browser`)'
);

/** A held action that is gone. */
const EXPIRED = problemResponse(
  'The action expired, was cancelled or already ran, or a held call’s own caller bar refused ' +
    'this caller (`expired`, answered as `404`)'
);

/** Describe the existing ceremony, including the action kinds the sheet can show. */
function documentCeremonyRoutes(registry: OpenAPIRegistry, registered: ReadonlySet<string>): void {
  const path = '/api/step-up/{heldActionId}';
  const params = z.object({ heldActionId: z.string().min(1) });
  if (!registered.has(`get ${path}`))
    registry.registerPath({
      method: 'get',
      path,
      tags: ['Access'],
      summary: 'Read an action waiting for confirmation',
      request: { params },
      responses: {
        200: {
          description: 'The action held by this browser',
          content: { 'application/json': { schema: HeldStepUpViewSchema } },
        },
        403: NOT_THIS_BROWSER,
        404: EXPIRED,
      },
    });
  for (const [method, schema] of [
    ['password', StepUpPasswordBodySchema],
    ['change-password', StepUpChangePasswordBodySchema],
  ] as const) {
    const confirmPath = `${path}/${method}`;
    if (!registered.has(`post ${confirmPath}`))
      registry.registerPath({
        method: 'post',
        path: confirmPath,
        tags: ['Access'],
        summary: 'Confirm one held action',
        description:
          'The same signed-in browser confirms this fixed action. Its result carries the held action’s own status and response.',
        request: { params, body: { content: { 'application/json': { schema } } } },
        responses: {
          200: {
            description: 'The action ran once',
            content: { 'application/json': { schema: StepUpConfirmedBodySchema } },
          },
          400: problemResponse(
            'No password sent, or a new password too short or too long, with `minLength` ' +
              '(`invalid_request`)'
          ),
          403: problemResponse(
            'Refused: a wrong password with `triesLeft` (`wrong_password`), the last one ' +
              '(`too_many_tries`), a connection a password may not cross ' +
              '(`insecure_connection`), or not this browser (`person_only`, ' +
              '`held_by_another_browser`)'
          ),
          404: EXPIRED,
          409: problemResponse(
            'Can’t confirm now: a matched password too short, with `minLength` ' +
              '(`password_too_short`), no owner password (`no_password`), a mini app an agent ' +
              'can edit, with `blockedBy` (`extension_risk`), or a sign-in or page from before ' +
              'a change, with `stale` (`stale_sign_in`, `stale_page`)'
          ),
          412: problemResponse(
            'The stored request changed after it was held (`precondition_failed`)'
          ),
          429: problemResponse(
            'Too many wrong passwords lately; `retryAfterMs` and `Retry-After` say when ' +
              '(`rate_limited`)'
          ),
          500: problemResponse('The confirmed action failed to run (`internal_error`)'),
        },
      });
  }
  if (!registered.has(`delete ${path}`))
    registry.registerPath({
      method: 'delete',
      path,
      tags: ['Access'],
      summary: 'Cancel one held action',
      request: { params },
      responses: {
        204: { description: 'The action was cancelled without running' },
        403: NOT_THIS_BROWSER,
        404: EXPIRED,
      },
    });
}
