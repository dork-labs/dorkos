/**
 * The runtime connect routes still served by hand (`routes/runtimes.ts`,
 * `routes/runtimes-doe-setup.ts`): the DorkOS model's key, and trying a key before
 * it is saved. These entries describe what the routes answer today; they
 * validate nothing. The key-check answer is an interface in
 * `@dorkos/shared/runtime-connect`, mirrored here by hand.
 *
 * @module services/core/openapi/runtimes-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { DoeCredentialRequestSchema } from '@dorkos/shared/runtime-connect-schemas';
import { INTERNAL_ERROR_RESPONSE, problemResponse } from './problem-openapi.js';

const TAGS = ['Runtimes'];

/** Every route here answers only a caller at this computer. */
const AT_THIS_COMPUTER = 'Only at this computer. ';

/** Mirrors `CredentialCheckResult`: a key that is not accepted is still a `200`. */
const CredentialCheckResultSchema = z
  .discriminatedUnion('ok', [
    z.object({ ok: z.literal(true) }),
    z.object({
      ok: z.literal(false),
      reason: z.enum(['rejected', 'unreachable', 'unexpected']),
      message: z.string().describe('One line a person can act on. It never holds the key.'),
    }),
  ])
  .openapi('CredentialCheckResult');

/** The refusals of a key check, which saves nothing. */
const checkRefusals = {
  403: problemResponse(
    '`operator_only`: not at this computer; `not_from_network`: a network sign-in, refused before ' +
      'the route'
  ),
  500: INTERNAL_ERROR_RESPONSE,
};

/** The refusals of saving the model's key, which only the owner at this computer does. */
const ownerRefusals = problemResponse(
  '`operator_only`: not at this computer, or a caller the front-door bar turns away (an agent, ' +
    'an API key, a program); `owner_only`: signed in, but not the owner; `person_only`: no ' +
    'person; `not_from_network`: a network sign-in, refused before the route'
);

/** The DorkOS model setup: its key. */
function registerDoeSetupOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/runtimes/doe/credential',
    tags: TAGS,
    summary: 'Save the DorkOS model’s API key and settings',
    description:
      AT_THIS_COMPUTER +
      'Only the owner. Saves the key, bound to the endpoint in `inference`, and the settings ' +
      'with it. The answer never carries the key. An Anthropic subscription token is refused: ' +
      'it cannot run DorkOS agents.',
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: DoeCredentialRequestSchema,
          },
        },
      },
    },
    responses: {
      200: {
        description: 'Saved',
        content: {
          'application/json': {
            schema: z.object({ ok: z.literal(true), hasKey: z.literal(true) }),
          },
        },
      },
      400: problemResponse(
        '`invalid_request`: no key, a subscription token, a source other than an API key, or ' +
          'settings that fail their checks'
      ),
      403: ownerRefusals,
      500: INTERNAL_ERROR_RESPONSE,
    },
  });
}

/** Trying a key against its own service, saving nothing. */
function registerCredentialChecksOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/runtimes/opencode/provider/credential/checks',
    tags: TAGS,
    summary: 'Try a key for OpenCode’s service',
    description:
      AT_THIS_COMPUTER +
      'Tries the key against the service it is for, the same check a save runs, and saves ' +
      'nothing. Leave `secret` out to try the saved key, which is only ever sent to the address ' +
      'it was saved for. A key that is not accepted is a `200` with `ok: false`. The answer ' +
      'never carries the key.',
    request: {
      body: {
        content: {
          'application/json': {
            schema: z.object({
              providerId: z.string().min(1),
              secret: z.string().min(1).optional(),
              baseURL: z.string().nullable().optional(),
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description: 'Whether the service accepted the key',
        content: { 'application/json': { schema: CredentialCheckResultSchema } },
      },
      400: problemResponse(
        '`invalid_request`: no service named, a service DorkOS can’t pass a key to, or no key ' +
          'sent and none saved'
      ),
      ...checkRefusals,
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/runtimes/{type}/credential/checks',
    tags: TAGS,
    summary: 'Try a runtime’s own key',
    description:
      AT_THIS_COMPUTER +
      'Tries Claude Code’s key against Anthropic, or Codex’s against OpenAI, and saves ' +
      'nothing. Leave `secret` out to try the saved key; only Claude Code has one DorkOS can ' +
      'try. A key that is not accepted is a `200` with `ok: false`.',
    request: {
      params: z.object({ type: z.string().describe('The runtime: `claude-code` or `codex`.') }),
      body: {
        content: {
          'application/json': { schema: z.object({ secret: z.string().min(1).optional() }) },
        },
      },
    },
    responses: {
      200: {
        description: 'Whether the service accepted the key',
        content: { 'application/json': { schema: CredentialCheckResultSchema } },
      },
      400: problemResponse(
        '`invalid_request`: the key is not a string, the runtime has no key of its own, or no ' +
          'key sent and none saved'
      ),
      ...checkRefusals,
    },
  });
}

/**
 * Register the runtime connect routes served by hand.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerRuntimesOpenApi(registry: OpenAPIRegistry): void {
  registerDoeSetupOpenApi(registry);
  registerCredentialChecksOpenApi(registry);
}
