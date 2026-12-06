/**
 * OpenAPI entries for a person's own signed-in devices (F4 part 2, DOR-2969,
 * `routes/devices.ts`). Bodies are the shared schemas
 * (`@dorkos/shared/signed-in-devices`).
 *
 * @module services/core/auth/sessions/devices-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';
import {
  SignedInDeviceListSchema,
  SignOutEverywhereElseResultSchema,
  NetworkSignInApprovalSchema,
  NetworkSignInDecisionSchema,
  NetworkSignInRequestListSchema,
} from '@dorkos/shared/signed-in-devices';
import { problemResponse } from '../../openapi/problem-openapi.js';

const TAGS = ['Devices'];

const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const PEOPLE_ONLY = problemResponse(
  'An agent, a per-user API key or the relay (`person_only`); for a write, not from the ' +
    'app’s own page (`origin_not_allowed`), or not the owner at the computer DorkOS runs on ' +
    'or signed in over https (`operator_only`)'
);
const SIGNED_OUT = problemResponse('Not signed in (`unauthenticated`)');
const PASSKEY_CONFLICT = problemResponse(
  'No passkey on this computer (`passkey_needed`), or it belongs to another of its ' +
    'addresses (`passkey_on_other_address`)'
);

/** The passkey check a 428 hands back: one named component for both routes that send it. */
export const PasskeyCheckRequiredSchema = z
  .object({ code: z.string(), options: z.unknown() })
  .openapi('PasskeyCheckRequired');

/**
 * Register the devices routes.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerDevicesOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/devices/sessions',
    tags: TAGS,
    summary: 'Your signed-in devices',
    description:
      "The signed-in person's own live sign-ins: how each came in, when it was made and last " +
      'used, and which one is asking. Each is named by an opaque id, never its token. A person ' +
      "at this computer whose gate asks for no password sees the owner's. A page at a time, " +
      'the asking one first, then the most recently used: pass `nextCursor` back as `cursor` ' +
      'for the next page; null on the last one.',
    request: { query: PageQuerySchema },
    responses: {
      200: json(
        SignedInDeviceListSchema.extend({ nextCursor: nextCursorOutput }),
        'One page of sign-ins, the asking one first'
      ),
      400: problemResponse(
        '`invalid_request`: `limit` is out of range, the query has another field, or the ' +
          'cursor was not given by this list'
      ),
      401: SIGNED_OUT,
      403: PEOPLE_ONLY,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/devices/sessions/{id}',
    tags: TAGS,
    summary: 'Sign out one device',
    description:
      'Ends one sign-in, closes every stream, socket and terminal it had open, and stops ' +
      'the chats it started. Your own current sign-in from anywhere; any other only from ' +
      'the owner at the computer DorkOS runs on or signed in over https, never ' +
      'from a plain-http network sign-in.',
    request: { params: z.object({ id: z.string() }) },
    responses: {
      204: { description: 'Signed out' },
      401: SIGNED_OUT,
      403: PEOPLE_ONLY,
      404: problemResponse('No live sign-in of yours has that id (`not_found`)'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/devices/sessions',
    // Set by hand: the derived `devices.deleteSessions` is signing out one device.
    operationId: 'devices.deleteOtherSessions',
    tags: TAGS,
    summary: 'Sign out everywhere else',
    description:
      'Ends every sign-in but the asking one (all of them when the asker has none) and closes ' +
      'what each had open. Only from the owner at the computer DorkOS runs on or signed in ' +
      'over https, never from a plain-http network sign-in.',
    responses: {
      200: json(SignOutEverywhereElseResultSchema, 'How many sign-ins ended'),
      401: SIGNED_OUT,
      403: PEOPLE_ONLY,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/devices/sessions/{id}/runs-agents',
    tags: TAGS,
    summary: 'Let a device on the network run agents',
    description:
      'Lets one network sign-in start turns at the agent’s own level, or stops it. Every ' +
      'sign-in starts with this off. Only the owner at the computer DorkOS runs on may ' +
      'change it, from the app’s own page. Turning it on needs a fresh passkey check, as ' +
      'approving a sign-in does: the first call answers `428` (`PASSKEY_CHECK_REQUIRED`), the ' +
      'second sends `{ on, passkey }`. It ends when the device signs out or sits unused for ' +
      '12 hours.',
    request: {
      params: z.object({ id: z.string() }),
      body: {
        content: {
          'application/json': {
            schema: z.object({ on: z.boolean(), passkey: z.unknown().optional() }),
          },
        },
      },
    },
    responses: {
      204: { description: 'Changed' },
      400: problemResponse('`on` is missing or not a boolean (`invalid_request`)'),
      401: problemResponse(
        'Not signed in (`unauthenticated`), or the passkey check did not pass (`passkey_refused`)'
      ),
      403: PEOPLE_ONLY,
      404: problemResponse('No live network sign-in of yours has that id (`not_found`)'),
      409: PASSKEY_CONFLICT,
      428: json(
        PasskeyCheckRequiredSchema,
        'Run this passkey check, then call again with its response'
      ),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/devices/sign-in-requests',
    tags: TAGS,
    summary: 'Devices asking to sign in over the network',
    description:
      'Devices on the network waiting for the owner to approve their sign-in: what each says it ' +
      'is, its address and when it asked. Only for the owner at the computer DorkOS runs on.',
    responses: {
      200: json(NetworkSignInRequestListSchema, 'The waiting requests, newest first'),
      401: SIGNED_OUT,
      403: PEOPLE_ONLY,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/devices/sign-in-requests/{id}/decision',
    operationId: 'devices.answer_sign_in_request',
    tags: TAGS,
    summary: 'Approve or decline a network sign-in',
    description:
      '`{ answer: "approve" }` approves one waiting device and answers a one-time code to type ' +
      'on it. The first call answers `428` with a passkey check (`PASSKEY_CHECK_REQUIRED`); the ' +
      'second sends `{ answer: "approve", passkey }`, the browser’s response to it. Each check ' +
      'approves one request once. With no passkey on this computer it answers `409` ' +
      '(`passkey_needed`). `{ answer: "decline" }` turns the device away and answers `204`; it ' +
      'never asks for a passkey, and a decline that carries one is refused. Only for the owner at the computer DorkOS runs on, from ' +
      'the app’s own page.',
    request: {
      params: z.object({ id: z.string() }),
      body: {
        required: true,
        content: {
          'application/json': { schema: NetworkSignInDecisionSchema },
        },
      },
    },
    responses: {
      200: json(NetworkSignInApprovalSchema, 'Approved: the code to type on the device'),
      204: { description: 'Declined' },
      400: problemResponse(
        'The body is not exactly `{ answer: "approve", passkey? }` or `{ answer: "decline" }` ' +
          '(`invalid_request`); nothing is approved, declined or spent'
      ),
      401: problemResponse(
        'Not signed in (`unauthenticated`), or the passkey check did not pass (`passkey_refused`)'
      ),
      403: PEOPLE_ONLY,
      404: problemResponse('That request has ended (`not_found`)'),
      409: PASSKEY_CONFLICT,
      428: json(
        PasskeyCheckRequiredSchema,
        'Run this passkey check, then call again with its response'
      ),
    },
  });
}
