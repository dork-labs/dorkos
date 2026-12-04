/**
 * OpenAPI entries for the chat connection routes that stay by hand
 * (`routes/relay-adapters.ts`, `routes/relay-adapter-http.ts`): re-reading the
 * saved connections, turning one off, confirming the settings it may send, its
 * event log and the chats it has seen, and testing a chat route. These entries
 * describe what the routes answer; they validate nothing.
 *
 * Every write here under `/api/relay/adapters` and `/api/relay/bindings` is
 * refused from a device on your network with `403 not_from_network`: only the
 * person at this computer changes who reaches the agents.
 *
 * @module services/core/openapi/relay/relay-adapter-controls-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  BindingTestResultSchema,
  ObservedChatsResponseSchema,
  TraceSpanSchema,
} from '@dorkos/shared/relay-schemas';
import { StepUpRequiredBodySchema } from '@dorkos/shared/step-up';
import { problemResponse } from '../problem-openapi.js';

const TAGS = ['Relay'];

const connectionParams = z.object({ id: z.string().describe('The connection’s id.') });

const ok = {
  description: 'Done',
  content: { 'application/json': { schema: z.object({ ok: z.literal(true) }) } },
};

const fromNetwork =
  '`not_from_network`: sent from a device on your network. Change who reaches your agents only at this computer.';
const noConnection = problemResponse('`not_found`: no connection with that id.');
const tracingOff = problemResponse(
  '`not_found`: delivery tracing is off here, so there is nothing to read.'
);

/** How many rows a connection's event and chat reads answer, as their `limit` reads it. */
function limitQuery(max: number) {
  return z.object({
    limit: z
      .number()
      .int()
      .optional()
      .describe(
        `How many to answer, newest first: 100 by default. Kept between 1 and ${max}; anything that is not a number reads as 100.`
      ),
  });
}

/** Re-read, turn off and confirm a connection. */
function registerConnectionWritesOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/relay/adapters/reloads',
    tags: TAGS,
    summary: 'Re-read the saved chat connections',
    description:
      'Reads the saved connections from disk again: ones removed or turned off stop, and newly turned on ones start. DorkOS also does this by itself when the file changes.',
    responses: {
      200: ok,
      403: problemResponse(fromNetwork),
      500: problemResponse('`internal_error`: the connections could not be read again.'),
    },
  });
  registry.registerPath({
    method: 'delete',
    path: '/api/relay/adapters/{id}/enabled',
    tags: TAGS,
    summary: 'Turn a chat connection off',
    description:
      'Stops the connection and keeps it saved. Turning it back on is `PUT` on the same path, which asks the owner to confirm.',
    request: { params: connectionParams },
    responses: {
      200: ok,
      403: problemResponse(fromNetwork),
      404: noConnection,
      500: problemResponse('`internal_error`: the connection could not be turned off.'),
    },
  });
  const ownerOnly =
    '`person_only` (an agent, a program key or another credential sent it), `owner_only` (a signed-in person who does not own this computer), or ' +
    fromNetwork;
  registry.registerPath({
    method: 'post',
    path: '/api/relay/adapters/{id}/confirm-references',
    tags: TAGS,
    summary: 'Confirm the settings a chat connection may send',
    description:
      'The owner confirms a connection paused because it names `env:` or `keychain:` settings nobody confirmed. `fingerprint` names exactly the summary the owner was shown. Once an owner exists, the owner confirms it’s them first (`428`); before that, only the person at this computer may confirm, with no sheet.',
    request: {
      params: connectionParams,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              fingerprint: z.string().describe('The summary of settings the owner was shown.'),
            }),
          },
        },
      },
    },
    responses: {
      200: ok,
      400: problemResponse(
        '`invalid_request`: no `fingerprint`, or the connection’s settings no longer pass their checks.'
      ),
      403: problemResponse(ownerOnly),
      404: noConnection,
      412: problemResponse(
        '`precondition_failed`: the connection changed since the owner looked. Check it, then confirm again.'
      ),
      428: {
        description:
          'Confirm this action in the app. Complete /api/step-up/{heldActionId}/password from the same signed-in browser. Nothing has changed yet. This answer is the step-up body below as `application/json`, not an `application/problem+json` document.',
        headers: {
          'Cache-Control': {
            description: 'Always `no-store`: the held action is for this request only.',
            schema: { type: 'string', enum: ['no-store'] },
          },
        },
        content: { 'application/json': { schema: StepUpRequiredBodySchema } },
      },
      500: problemResponse('`internal_error`: the setting could not be confirmed.'),
    },
  });
  registry.registerPath({
    method: 'delete',
    path: '/api/relay/adapters/{id}/confirm-references',
    // The derived id would be the POST's (`confirm-references` starts with a command word).
    operationId: 'relay.deleteAdaptersConfirmReferences',
    tags: TAGS,
    summary: 'Take back a confirmed setting',
    description:
      'Undoes the confirm: the connection pauses again until its settings are confirmed. It only narrows, so it answers at once, but only to the owner.',
    request: { params: connectionParams },
    responses: {
      200: ok,
      403: problemResponse(ownerOnly),
      404: noConnection,
      500: problemResponse('`internal_error`: the confirm could not be taken back.'),
    },
  });
}

/** A connection's event log and seen chats, and the chat route test. */
function registerConnectionReadsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/relay/adapters/{id}/events',
    tags: TAGS,
    summary: 'Read a chat connection’s event log',
    description:
      'The connection’s recorded events, newest first: at most 500, which is all DorkOS keeps per connection. An id with no events answers an empty list.',
    request: { params: connectionParams, query: limitQuery(500) },
    responses: {
      200: {
        description: 'The events',
        content: {
          'application/json': { schema: z.object({ events: z.array(TraceSpanSchema) }) },
        },
      },
      404: tracingOff,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/relay/adapters/{id}/chats',
    tags: TAGS,
    summary: 'List the chats a connection has seen',
    description:
      'Chats that messaged this connection recently, most recent first, read from delivery traces. A chat quiet for longer than the traces are kept drops off until it sends again. An id with no chats answers an empty list.',
    request: { params: connectionParams, query: limitQuery(500) },
    responses: {
      200: {
        description: 'The chats',
        content: { 'application/json': { schema: ObservedChatsResponseSchema } },
      },
      404: tracingOff,
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/relay/bindings/{id}/tests',
    tags: TAGS,
    summary: 'Test a chat route',
    description:
      'Sends a test message through the chat route’s matching, without starting the agent, and answers where it would have gone. At most 10 tests a minute per caller; every attempt counts.',
    request: { params: z.object({ id: z.string().describe('The chat route’s id.') }) },
    responses: {
      200: {
        description: 'How the test went',
        headers: {
          'RateLimit-Policy': { description: '`10;w=60`.', schema: { type: 'string' } },
          'RateLimit-Limit': { description: '`10`.', schema: { type: 'string' } },
          'RateLimit-Remaining': {
            description: 'Tests left in this minute.',
            schema: { type: 'string' },
          },
          'RateLimit-Reset': {
            description: 'Seconds until the minute resets.',
            schema: { type: 'string' },
          },
        },
        content: { 'application/json': { schema: BindingTestResultSchema } },
      },
      403: problemResponse(fromNetwork),
      404: problemResponse('`not_found`: no chat route with that id.'),
      409: problemResponse('`chat_route_paused`: the chat route is paused. Resume it to test it.'),
      429: problemResponse('`rate_limited`: more than 10 tests this minute.'),
      500: problemResponse('`internal_error`: the test could not run.'),
      503: problemResponse('`temporarily_unavailable`: chat routes are still starting.'),
    },
  });
}

/**
 * Register the chat connection routes that stay by hand.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerRelayAdapterControlsOpenApi(registry: OpenAPIRegistry): void {
  registerConnectionWritesOpenApi(registry);
  registerConnectionReadsOpenApi(registry);
}
