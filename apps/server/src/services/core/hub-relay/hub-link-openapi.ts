/**
 * OpenAPI entries for linking a computer to a hub (step B3, DOR-2946): the
 * owner minting a link code and unlinking a computer
 * (`routes/hub-computer-links.ts`), and a computer redeeming the code
 * (`routes/hub-link.ts`), and a linked computer re-keying after the hub signed
 * everyone out (`computer-rekey.ts`). Bodies are the protocol's own
 * (`@dorkos/shared/session-relay-link`, and v2's `@dorkos/shared/wire/link`).
 *
 * @module services/core/hub-relay/hub-link-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { HubLinkCodeSchema } from '@dorkos/shared/session-relay-link';
import { AnyRelayLinkRequestSchema, AnyRelayLinkResponseSchema } from '@dorkos/shared/wire/link';
import { problemResponse } from '../openapi/problem-openapi.js';
import {
  RekeyAnswerSchema,
  RekeyChallengeRequestSchema,
  RekeyChallengeSchema,
  RekeyRequestSchema,
} from '@dorkos/shared/wire/rekey';

const TAGS = ['Hub'];

const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const OWNER_ONLY = problemResponse(
  "Not the person's own browser sign-in (`person_only`): an agent or an API key never " +
    'reaches these routes'
);

/**
 * Register the hub's link routes.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerHubLinkOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/hub/computers/link-code',
    tags: TAGS,
    summary: 'Make a code to link a computer',
    description:
      "On a hub, for its owner's own browser sign-in: a one-time code, good for ten minutes, " +
      "with the hub's host folded in (`<code>@<host>`). The owner pastes it into DorkOS on the " +
      'computer to link. At most three are outstanding; another drops the oldest.',
    responses: {
      200: json(HubLinkCodeSchema, 'The code, and when it stops working'),
      403: OWNER_ONLY,
      404: problemResponse('Not a hub (`not_found`)'),
      503: problemResponse('The hub is not serving yet (`temporarily_unavailable`)'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/hub/computers/{computerId}',
    tags: TAGS,
    summary: 'Unlink a computer',
    description:
      "On a hub, for its owner's own browser sign-in: forgets the computer, so its relay " +
      'secret stops working, and ends anything it has open on the hub now.',
    request: { params: z.object({ computerId: z.string() }) },
    responses: {
      204: { description: 'Unlinked' },
      403: OWNER_ONLY,
      404: problemResponse('Not a hub, or no such linked computer (`not_found`)'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/hub/link',
    tags: TAGS,
    summary: 'Link a computer with a code',
    description:
      'Open only on a hub; on a computer it asks for a sign-in like anywhere ' +
      'else. Sent by DorkOS on the computer, never a browser, with no sign-in: the link code is the ' +
      "credential. The request is signed with the computer's own key; the answer carries the " +
      "hub's key and is signed with it. A wrong, expired or used code and a bad signature get " +
      'the same 401. A v2 request gets a v2 answer, which also signs what the code linked the ' +
      'computer as, the pipe it linked over and the path it dials; a v1 request gets v1.',
    request: {
      body: { content: { 'application/json': { schema: AnyRelayLinkRequestSchema } } },
    },
    responses: {
      200: json(AnyRelayLinkResponseSchema, 'Linked'),
      400: problemResponse('Not a link request (`invalid_request`, `malformed_request`)'),
      401: problemResponse('The code or the signature did not check out (`link_code_refused`)'),
      403: problemResponse('A browser sent it (`forbidden`)'),
      404: problemResponse('Not a hub (`not_found`)'),
      409: problemResponse(
        'That computer id is already linked under another key or as another role ' +
          '(`already_linked`), or the hub cannot link another (`computer_limit_reached`)'
      ),
      413: problemResponse('The body is over 4 KB (`request_too_large`)'),
      426: problemResponse(
        'A v1 request redeemed a code minted for an agent computer; the code is spent ' +
          '(`needs_update`)'
      ),
      429: problemResponse('Too many wrong codes lately, from anywhere (`rate_limited`)'),
      503: problemResponse(
        'The hub is not serving, or has no signing key yet (`temporarily_unavailable`)'
      ),
    },
  });

  const REKEY_COMMON = {
    400: problemResponse('Not a re-key request (`malformed_request`)'),
    401: problemResponse(
      'The computer cannot re-key: unknown, not asked to, or the challenge or signature ' +
        'did not check out (`rekey_refused`). Its owner links it again.'
    ),
    403: problemResponse('A browser sent it (`forbidden`)'),
    404: problemResponse('Not a hub (`not_found`)'),
    413: problemResponse('The body is over 4 KB (`request_too_large`)'),
    503: problemResponse(
      'The hub is not serving, or is too busy for another re-key now (`temporarily_unavailable`); try again'
    ),
  };

  registry.registerPath({
    method: 'post',
    path: '/api/hub/relay-challenges',
    tags: TAGS,
    summary: 'Ask for a re-key challenge',
    description:
      'Open only on a hub, and sent by DorkOS on a linked computer after the hub signed ' +
      'everyone out. A fresh challenge for that computer, good for one minute and one try; ' +
      'a new one replaces the last.',
    request: {
      body: { content: { 'application/json': { schema: RekeyChallengeRequestSchema } } },
    },
    responses: { 200: json(RekeyChallengeSchema, 'The challenge'), ...REKEY_COMMON },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/hub/relay-secrets',
    tags: TAGS,
    summary: 'Re-key a linked computer',
    description:
      'Open only on a hub. The computer picks a new relay secret and sends only its hash, ' +
      'signing the challenge, the hub address, its id and that hash with the key the hub ' +
      'pinned when it linked. The challenge is spent by the first try, so a replay is ' +
      'refused; the same re-key with a fresh challenge is answered again.',
    request: {
      body: { content: { 'application/json': { schema: RekeyRequestSchema } } },
    },
    responses: { 200: json(RekeyAnswerSchema, 'The hash is taken'), ...REKEY_COMMON },
  });
}
