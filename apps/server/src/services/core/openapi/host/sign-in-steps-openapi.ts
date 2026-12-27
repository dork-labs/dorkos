/**
 * A sign-in step the app takes after a session gate, in the internal part of the
 * API document: the owner's one password step-up at this computer
 * (`routes/person-session.ts`). This entry describes what the route answers; it
 * validates nothing. The page a browser lands on after signing in to a service is
 * capabilities the mount serves and documents (`sign-in-landings.*`, DOR-4978).
 *
 * @module services/core/openapi/host/sign-in-steps-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { AuthRequiredBodySchema } from '@dorkos/shared/schemas';
import {
  PERSON_PROOF_HEADER,
  PersonSessionRequestSchema,
  PersonSessionResponseSchema,
} from '@dorkos/shared/person-session';
import { problemResponse as error } from '../problem-openapi.js';

/** The login gate's answer when it asks for a sign-in here too. */
const GATE_401 = {
  description:
    'Login is on, the request carries no sign-in, and a password is asked for at this computer ' +
    'too: the login gate’s body',
  content: { 'application/json': { schema: AuthRequiredBodySchema } },
};

const NO_STORE = {
  'Cache-Control': {
    description: 'Always `no-store`.',
    schema: { type: 'string' as const, enum: ['no-store'] },
  },
};

/** The owner's password step-up at this computer. */
function registerPersonSessionOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/person-session',
    tags: ['Auth'],
    summary: 'Confirm it’s you at this computer',
    description:
      'The owner’s password, asked once when the app at this computer has no sign-in and an ' +
      'action needs the person (`person_session_required`). A match sets a long-lived sign-in ' +
      'cookie that works only at this computer, and answers the person proof the app sends ' +
      `beside it in \`${PERSON_PROOF_HEADER}\`. Only a request from this computer, from the ` +
      'app’s own page or no page, naming no agent and carrying no key or approval token, may ' +
      'ask. Wrong passwords are limited for every caller at once.',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: PersonSessionRequestSchema } },
      },
    },
    responses: {
      200: {
        description: 'The password matched',
        headers: {
          ...NO_STORE,
          'Set-Cookie': {
            description: 'The sign-in, for this computer only.',
            schema: { type: 'string' },
          },
        },
        content: { 'application/json': { schema: PersonSessionResponseSchema } },
      },
      400: error('No password sent (`invalid_request`)'),
      401: GATE_401,
      403: error(
        'A wrong password (`wrong_password`); not from this computer (`operator_only`); or a ' +
          'program, an agent, or a page that isn’t the app’s own (`person_only`)'
      ),
      409: error('No owner account yet (`no_owner`), or the owner has no password (`no_password`)'),
      429: error(
        'Too many wrong passwords lately; `retryAfterMs` and `Retry-After` say when to try again ' +
          '(`rate_limited`)'
      ),
    },
  });
}

/**
 * Register the owner's step-up.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerSignInStepsOpenApi(registry: OpenAPIRegistry): void {
  registerPersonSessionOpenApi(registry);
}
