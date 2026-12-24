/**
 * Contract for the Relay route groups, which move to Hono together in
 * DOR-2811: the message bus (`/api/relay/messages`, `/endpoints`,
 * `/dead-letters`, `/metrics`, the traces and the deprecated `/stream`), the
 * connections and their chat routes (`/adapters`, `/bindings`) and the claim
 * feed (`/unclaimed-chats`). That PR must pass this file unchanged.
 *
 * The signed webhook receiver (`POST /webhooks/:adapterId`) is gone: a webhook
 * only sends now (spec `one-wake-and-watchers` §10.6, P19), so its old path is
 * the `/api` 404 and its outbound send still reaches its address.
 *
 * Four servers:
 *
 * 1. Relay on, login off, nothing set up: every read's shape, validation
 *    answers, the reserved-sender and reserved-subject refusals, 404s, HEAD,
 *    trailing slashes, and the refusals a caller earns with headers alone.
 * 2. Relay on, login off, driven by hand: a webhook connection that takes no
 *    post and still sends out, an endpoint registered and read, a chat
 *    route made, moved, tested and deleted for a seeded agent, and the event
 *    stream's first frame.
 * 3. Relay on, login on: no credential is refused at the gate; the owner's
 *    cookie passes.
 * 4. Relay off: none of these paths exist; the setup reads the capability
 *    mount serves say they aren't on this computer.
 *
 * Nothing leaves the machine: the webhook connection's outbound address is a
 * listener this file opens on loopback.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  BOOT_HOOK_TIMEOUT_MS,
  bootComposedServer,
  checkContractCase,
  contractSuite,
  type ComposedServer,
  type ContractCase,
  stepUpAt,
  confirmSetupAnswer,
} from './harness.js';
import { ADAPTERS, CATALOG, ENDPOINTS, MESSAGE_PAGE } from './fixtures/relay-shapes.js';
import { BINDING_ROWS } from './fixtures/relay-binding-rows.js';
import { problemBody } from '@dorkos/http-kit';

const JSON_TYPE = { 'content-type': /^application\/json\b/ };
const NOT_FOUND = problemBody('not_found', {
  detail: 'This server has no API route at that path.',
});
/** An agent header this machine never minted: the caller is a machine, unverified. */
const AGENT = { 'X-DorkOS-Agent': 'not-a-real-token' };
const FOREIGN_HOST = { host: 'evil.example' };
const VALIDATION_FAILED = z
  .object({ code: z.literal('invalid_request'), issues: z.unknown() })
  .loose();
const MALFORMED_JSON = z.object({ code: z.literal('malformed_request') }).loose();
const CORS_REFUSED = z.object({ code: z.literal('origin_not_allowed') }).loose();
const TOO_LARGE = z.object({ code: z.literal('request_too_large') }).loose();
const HOST_REFUSED = z.object({ code: z.literal('host_not_allowed') }).loose();
const AUTH_REQUIRED = z.object({ code: z.literal('AUTH_REQUIRED') }).loose();
const CHAT_ROUTE_WIDENS = z.object({ code: z.literal('chat_route_widens') }).loose();
const BINDING_NOT_FOUND = problemBody('not_found', { detail: 'That chat route doesn’t exist.' });
const CONNECTION_NOT_FOUND = problemBody('not_found', { detail: 'That connection doesn’t exist.' });
const ENDPOINT_NOT_FOUND = problemBody('not_found', { detail: 'That address has no mailbox.' });
const UNKNOWN_AGENT = problemBody('invalid_request', {
  detail: 'That agent isn’t registered here.',
});
const RECEIPT_NOT_FOUND = problemBody('not_found', {
  detail: 'No delivery status for that message.',
});
/** Any problem document with this code. */
const problemWith = (code: string) =>
  z.object({ code: z.literal(code), detail: z.string() }).loose();
const CHAT_NOT_FOUND = problemBody('not_found', {
  detail: 'That chat isn’t waiting to be claimed.',
});
const TRACING_ABSENT_OR_EMPTY = problemBody('not_found', { detail: 'No trace for that message.' });
/** A well-formed relay message id no message has. */
const UNKNOWN_MESSAGE_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const DEAD_LETTER_GROUP = { source: 'contract.nobody', reason: 'nothing' };
const RATE_LIMIT_HEADERS = {
  'ratelimit-limit': '10',
  'ratelimit-policy': '10;w=60',
};

contractSuite('the Relay groups, login off, nothing set up', [
  // --- messages ---
  {
    name: 'GET /messages lists a page of messages',
    path: '/api/relay/messages',
    expect: { status: 200, headers: JSON_TYPE, schema: MESSAGE_PAGE },
  },
  {
    name: 'GET /messages/ with a trailing slash is the same route',
    path: '/api/relay/messages/',
    expect: { status: 200, schema: MESSAGE_PAGE },
  },
  {
    name: 'HEAD /messages answers with no body',
    method: 'HEAD',
    path: '/api/relay/messages',
    expect: { status: 200, headers: JSON_TYPE, body: '' },
  },
  {
    name: 'GET /messages with a limit out of range is a validation failure',
    path: '/api/relay/messages?limit=0',
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'GET /messages with an unknown status is a validation failure',
    path: '/api/relay/messages?status=nope',
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'GET /messages with a repeated subject is a validation failure',
    path: '/api/relay/messages?subject=a&subject=b',
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'GET an unknown message is a 404',
    path: `/api/relay/messages/${UNKNOWN_MESSAGE_ID}`,
    expect: {
      status: 404,
      body: problemBody('not_found', { detail: 'That message doesn’t exist.' }),
    },
  },
  {
    name: 'GET the status of a malformed message id is refused, never cached',
    path: '/api/relay/messages/not-an-id/status',
    expect: {
      status: 400,
      headers: { 'cache-control': 'no-store' },
      body: problemBody('invalid_request', { detail: 'That isn’t a message id.' }),
    },
  },
  {
    name: 'GET the status of an unknown message is a 404, never cached',
    path: `/api/relay/messages/${UNKNOWN_MESSAGE_ID}/status`,
    expect: {
      status: 404,
      headers: { 'cache-control': 'no-store' },
      body: RECEIPT_NOT_FOUND,
    },
  },
  {
    name: 'GET the trace of an unknown message is a 404',
    path: `/api/relay/messages/${UNKNOWN_MESSAGE_ID}/trace`,
    expect: { status: 404, body: TRACING_ABSENT_OR_EMPTY },
  },
  {
    name: 'POST /messages with an empty body is a validation failure',
    method: 'POST',
    path: '/api/relay/messages',
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'POST /messages with no subject is a validation failure',
    method: 'POST',
    path: '/api/relay/messages',
    body: { payload: 'hi', from: 'relay.human.console' },
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'POST /messages from a reserved server principal is refused',
    method: 'POST',
    path: '/api/relay/messages',
    body: { subject: 'relay.contract.inbox', payload: 'hi', from: 'relay.system.console' },
    expect: {
      status: 403,
      body: problemBody('reserved_sender', {
        detail: 'DorkOS keeps that sender for itself. Send as yourself instead.',
      }),
    },
  },
  {
    name: 'POST /messages to a server-owned destination is refused',
    method: 'POST',
    path: '/api/relay/messages',
    body: { subject: 'relay.system.tasks.x', payload: 'hi', from: 'relay.human.console' },
    expect: {
      status: 403,
      body: problemBody('reserved_subject', {
        detail: 'DorkOS keeps that address for itself. Send somewhere else.',
      }),
    },
  },
  {
    name: 'POST /messages with a server-owned reply address is refused',
    method: 'POST',
    path: '/api/relay/messages',
    body: {
      subject: 'relay.contract.inbox',
      payload: 'hi',
      from: 'relay.human.console',
      replyTo: 'relay.system.tasks.x',
    },
    expect: {
      status: 403,
      schema: problemWith('reserved_subject'),
    },
  },
  {
    name: 'POST /messages to an ordinary subject is published',
    method: 'POST',
    path: '/api/relay/messages',
    body: { subject: 'relay.contract.inbox', payload: 'hi', from: 'relay.human.console' },
    expect: {
      status: 200,
      headers: JSON_TYPE,
      schema: z.object({ messageId: z.string(), deliveredTo: z.number() }).loose(),
    },
  },
  {
    name: 'POST /messages with malformed JSON is the chain’s parse error',
    method: 'POST',
    path: '/api/relay/messages',
    headers: { 'content-type': 'application/json' },
    body: '{broken',
    expect: { status: 400, schema: MALFORMED_JSON },
  },
  {
    name: 'POST /messages over the JSON limit is refused before parsing',
    method: 'POST',
    path: '/api/relay/messages',
    body: { subject: 'relay.contract.inbox', payload: 'x'.repeat(1024 * 1024), from: 'a.b' },
    expect: { status: 413, schema: TOO_LARGE },
  },
  {
    name: 'GET /messages at a foreign host is refused by the host guard',
    path: '/api/relay/messages',
    headers: FOREIGN_HOST,
    expect: { status: 403, schema: HOST_REFUSED },
  },
  {
    name: 'GET /messages from a wrong browser origin is refused by CORS',
    path: '/api/relay/messages',
    headers: { origin: 'https://evil.example' },
    expect: { status: 403, schema: CORS_REFUSED },
  },
  {
    name: 'GET /conversations lists the exchanges',
    path: '/api/relay/conversations',
    expect: {
      status: 200,
      schema: z.object({ conversations: z.array(z.unknown()) }).strict(),
    },
  },
  // --- endpoints ---
  {
    name: 'GET /endpoints lists registered mailboxes',
    path: '/api/relay/endpoints',
    expect: { status: 200, headers: JSON_TYPE, schema: ENDPOINTS },
  },
  {
    name: 'POST /endpoints with no subject is a validation failure',
    method: 'POST',
    path: '/api/relay/endpoints',
    body: {},
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'POST /endpoints in a namespace DorkOS manages is refused',
    method: 'POST',
    path: '/api/relay/endpoints',
    body: { subject: 'relay.agent.someone' },
    expect: {
      status: 403,
      schema: problemWith('reserved_subject').extend({ reservedPrefixes: z.array(z.string()) }),
    },
  },
  {
    name: 'DELETE an endpoint nobody registered is a 404',
    method: 'DELETE',
    path: '/api/relay/endpoints/contract.nobody.here',
    expect: { status: 404, body: ENDPOINT_NOT_FOUND },
  },
  {
    name: 'GET the inbox of an endpoint nobody registered is a 404',
    path: '/api/relay/endpoints/contract.nobody.here/inbox',
    expect: { status: 404, body: ENDPOINT_NOT_FOUND },
  },
  {
    name: 'GET an inbox with an unknown status filter is a validation failure',
    path: '/api/relay/endpoints/contract.nobody.here/inbox?status=nope',
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'GET a bare endpoint path is the /api 404',
    path: '/api/relay/endpoints/contract.nobody.here',
    expect: { status: 404, body: NOT_FOUND },
  },
  // --- dead letters, metrics, traces ---
  {
    name: 'GET /dead-letters lists the dead letters',
    path: '/api/relay/dead-letters',
    expect: { status: 200, headers: JSON_TYPE, schema: z.array(z.unknown()) },
  },
  {
    name: 'GET /dead-letters with a malformed endpoint hash is a validation failure',
    path: '/api/relay/dead-letters?endpointHash=%20bad%20',
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'GET /dead-letters/aggregated groups them',
    path: '/api/relay/dead-letters/aggregated',
    expect: { status: 200, schema: z.object({ groups: z.array(z.unknown()) }).strict() },
  },
  {
    name: 'DELETE /dead-letters with no group named is refused',
    method: 'DELETE',
    path: '/api/relay/dead-letters',
    expect: {
      status: 400,
      body: problemBody('invalid_request', { detail: 'Send both `source` and `reason`.' }),
    },
  },
  {
    name: 'DELETE /dead-letters for a group that has none removes nothing',
    method: 'DELETE',
    path: '/api/relay/dead-letters',
    // Node sends a DELETE body only with a declared length.
    headers: { 'content-length': String(JSON.stringify(DEAD_LETTER_GROUP).length) },
    body: DEAD_LETTER_GROUP,
    expect: { status: 200, body: { removed: 0 } },
  },
  {
    name: 'GET /metrics reports the bus',
    path: '/api/relay/metrics',
    expect: { status: 200, headers: JSON_TYPE, schema: z.object({}).loose() },
  },
  {
    name: 'GET /trace/metrics reports delivery',
    path: '/api/relay/trace/metrics',
    expect: { status: 200, headers: JSON_TYPE, schema: z.object({}).loose() },
  },
  // --- adapters ---
  {
    name: 'GET /adapters/catalog lists what can be connected',
    path: '/api/relay/adapters/catalog',
    expect: { status: 200, headers: JSON_TYPE, schema: CATALOG },
  },
  {
    name: 'GET /adapters lists the connections',
    path: '/api/relay/adapters',
    expect: { status: 200, headers: JSON_TYPE, schema: ADAPTERS },
  },
  {
    name: 'GET an unknown connection is a 404',
    path: '/api/relay/adapters/contract-nobody',
    expect: { status: 404, body: CONNECTION_NOT_FOUND },
  },
  {
    name: 'POST /adapters/test with no type is a validation failure',
    method: 'POST',
    path: '/api/relay/adapters/config-tests',
    body: { config: {} },
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'POST /adapters with an id that is not a slug is a validation failure',
    method: 'POST',
    path: '/api/relay/adapters',
    body: { type: 'webhook', id: 'Not A Slug', config: {} },
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'POST /adapters of a type DorkOS does not know is refused with its code',
    method: 'POST',
    path: '/api/relay/adapters',
    body: { type: 'not-a-type', id: 'contract-unknown', config: {} },
    expect: {
      status: 400,
      body: problemBody('invalid_request', {
        detail: 'DorkOS doesn’t know that kind of connection.',
      }),
    },
  },
  {
    name: 'POST /adapters with a webhook config its schema refuses is a 400 with its code',
    method: 'POST',
    path: '/api/relay/adapters',
    body: {
      type: 'webhook',
      id: 'contract-bad-hook',
      config: {
        subject: 'relay.agent.x',
        outbound: { url: 'https://example.com/hook', secret: 'short' },
      },
    },
    expect: {
      status: 400,
      // The refused settings by key, for the form to mark; never their values.
      body: problemBody('invalid_request', {
        detail: 'Check this connection’s settings, then save again.',
        extensions: { fields: ['subject', 'outbound.secret'] },
      }),
    },
  },
  {
    name: 'DELETE an unknown connection is a 404 with its code',
    method: 'DELETE',
    path: '/api/relay/adapters/contract-nobody',
    expect: {
      status: 404,
      body: CONNECTION_NOT_FOUND,
    },
  },
  {
    name: 'PATCH a connection’s config with no config is a validation failure',
    method: 'PATCH',
    path: '/api/relay/adapters/contract-nobody/config',
    body: {},
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'PATCH an unknown connection’s config is a 404 with its code',
    method: 'PATCH',
    path: '/api/relay/adapters/contract-nobody/config',
    body: { config: {} },
    expect: {
      status: 404,
      body: CONNECTION_NOT_FOUND,
    },
  },
  {
    name: 'POST enable on an unknown connection is refused',
    method: 'PUT',
    path: '/api/relay/adapters/contract-nobody/enabled',
    expect: { status: 404, body: CONNECTION_NOT_FOUND },
  },
  {
    name: 'POST disable on an unknown connection is refused',
    method: 'DELETE',
    path: '/api/relay/adapters/contract-nobody/enabled',
    expect: { status: 404, body: CONNECTION_NOT_FOUND },
  },
  {
    name: 'GET a connection’s events lists them',
    path: '/api/relay/adapters/contract-nobody/events?limit=5',
    expect: { status: 200, body: { events: [] } },
  },
  {
    name: 'GET a connection’s events with a limit that is not a number uses the default',
    path: '/api/relay/adapters/contract-nobody/events?limit=abc',
    expect: { status: 200, body: { events: [] } },
  },
  {
    name: 'GET a connection’s chats lists them',
    path: '/api/relay/adapters/contract-nobody/chats',
    expect: { status: 200, body: { chats: [] } },
  },
  // --- bindings (the chat route doors, `fixtures/relay-binding-rows.ts`) ---
  ...BINDING_ROWS,
  {
    name: 'POST test on an unknown chat route is a 404, counted by the limiter',
    method: 'POST',
    path: '/api/relay/bindings/contract-nobody/tests',
    expect: {
      status: 404,
      headers: { ...RATE_LIMIT_HEADERS, 'ratelimit-remaining': '9' },
      body: BINDING_NOT_FOUND,
    },
  },
  // --- the old webhook receiver (P19, spec `one-wake-and-watchers` §10.6) ---
  {
    name: 'POST to the old inbound webhook path is the /api 404',
    method: 'POST',
    path: '/api/relay/webhooks/contract-nobody',
    body: '{}',
    headers: { 'content-type': 'application/json' },
    expect: { status: 404, body: NOT_FOUND },
  },
  // --- the claim feed ---
  {
    name: 'GET /unclaimed-chats lists pending chats',
    path: '/api/relay/unclaimed-chats',
    expect: { status: 200, headers: JSON_TYPE, body: { chats: [] } },
  },
  {
    name: 'GET /unclaimed-chats with an unknown status lists pending ones',
    path: '/api/relay/unclaimed-chats?status=nope',
    expect: { status: 200, body: { chats: [] } },
  },
  {
    name: 'GET /unclaimed-chats/ with a trailing slash is the same route',
    path: '/api/relay/unclaimed-chats/?status=blocked',
    expect: { status: 200, body: { chats: [] } },
  },
  {
    name: 'POST claim on an unknown chat is a 404, before the body is read',
    method: 'POST',
    path: '/api/relay/unclaimed-chats/contract-nobody/binding',
    body: { nope: true },
    expect: { status: 404, body: CHAT_NOT_FOUND },
  },
  {
    name: 'POST ignore on an unknown chat is a 404',
    method: 'POST',
    path: '/api/relay/unclaimed-chats/contract-nobody/ignore',
    expect: { status: 404, body: CHAT_NOT_FOUND },
  },
  {
    name: 'POST block on an unknown chat is a 404',
    method: 'POST',
    path: '/api/relay/unclaimed-chats/contract-nobody/block',
    expect: { status: 404, body: CHAT_NOT_FOUND },
  },
  {
    name: 'POST leave on an unknown chat is a 404',
    method: 'POST',
    path: '/api/relay/unclaimed-chats/contract-nobody/leave',
    expect: { status: 404, body: CHAT_NOT_FOUND },
  },
  // --- callers and strays ---
  {
    name: 'GET /adapters from an unverified agent is answered: no bar here',
    path: '/api/relay/adapters',
    headers: AGENT,
    expect: { status: 200, schema: ADAPTERS },
  },
  {
    name: 'GET an unknown path under /api/relay is the /api 404',
    path: '/api/relay/not-a-route',
    expect: { status: 404, body: NOT_FOUND },
  },
  {
    name: 'PUT /messages is the /api 404',
    method: 'PUT',
    path: '/api/relay/messages',
    body: {},
    expect: { status: 404, body: NOT_FOUND },
  },
]);

/** One answer, JSON-decoded. */
interface Answer {
  status: number;
  json: Record<string, unknown>;
  headers: Headers;
}

/** Send one request and decode its JSON answer. */
async function call(
  server: ComposedServer | undefined,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<Answer> {
  const res = await fetch(new URL(url, server!.baseUrl), {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return {
    status: res.status,
    json: text ? (JSON.parse(text) as Record<string, unknown>) : {},
    headers: res.headers,
  };
}

/** Send one setup request, failing loudly when the server refuses it. */
async function setup(
  server: ComposedServer | undefined,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
  confirmationPassword?: string
): Promise<Answer> {
  let answer = await call(server, method, url, body, headers);
  if (confirmationPassword)
    answer = await confirmSetupAnswer(server!.baseUrl, answer, confirmationPassword, headers);
  if (answer.status >= 300) {
    throw new Error(`${method} ${url} answered ${answer.status}: ${JSON.stringify(answer.json)}`);
  }
  return answer;
}

/** Check one case against a hand-driven server. */
async function check(
  server: ComposedServer | undefined,
  ask: Omit<ContractCase, 'name'>
): Promise<void> {
  await checkContractCase(server!.baseUrl, { name: ask.path, ...ask });
}

/**
 * Open `GET /api/events`, run `act` once it has connected, and read on until a
 * frame named `event` whose data contains `needle`; then close the stream.
 * Returns that frame's data.
 */
function frameOn(
  server: ComposedServer | undefined,
  event: string,
  needle: string,
  act: () => Promise<void>
): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.get(new URL('/api/events', server!.baseUrl), (res) => {
      let text = '';
      let acted = false;
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        text += chunk;
        if (!acted && text.includes('event: connected')) {
          acted = true;
          act().catch(reject);
        }
        for (const [, data] of text.matchAll(new RegExp(`event: ${event}\\ndata: (.*)\\n`, 'g'))) {
          if (!data!.includes(needle)) continue;
          resolve(data!);
          req.destroy();
          return;
        }
      });
      res.on('error', () => undefined);
    });
    req.on('error', (error) => {
      if (!req.destroyed) reject(error);
    });
  });
}

/** Sign up the owner and sign in; the cookie. */
async function ownerCookie(server: ComposedServer | undefined): Promise<Record<string, string>> {
  const owner = {
    email: `owner-${randomUUID().slice(0, 8)}@dork.test`,
    password: 'a-long-password-1',
  };
  const origin = { origin: server!.baseUrl };
  await setup(server, 'POST', '/api/auth/sign-up/email', { ...owner, name: 'Owner' }, origin);
  const signedIn = await setup(server, 'POST', '/api/auth/sign-in/email', owner, origin);
  return {
    cookie: signedIn.headers
      .getSetCookie()
      .map((value) => value.split(';')[0]!)
      .join('; '),
  };
}

const HOOK_ID = 'contract-hook';
const HOOK_SECRET = 'contract-webhook-secret-sixteen-plus';
const HOOK_SUBJECT = 'relay.webhook.contract';

/** One request the outbound sink took. */
interface SinkRequest {
  body: string;
  headers: http.IncomingHttpHeaders;
}

/**
 * A loopback listener the webhook connection's outbound address points at. It
 * keeps every request it takes, and `next()` waits for the next one.
 */
async function outboundSink(): Promise<{
  url: string;
  next: () => Promise<SinkRequest>;
  close: () => Promise<void>;
}> {
  const waiting: ((request: SinkRequest) => void)[] = [];
  const taken: SinkRequest[] = [];
  const sink = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => {
      const request = { body, headers: req.headers };
      const waiter = waiting.shift();
      if (waiter) waiter(request);
      else taken.push(request);
      res.writeHead(204).end();
    });
  });
  sink.listen(0, '127.0.0.1');
  await once(sink, 'listening');
  const { port } = sink.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/hook`,
    next: () => {
      const ready = taken.shift();
      return ready ? Promise.resolve(ready) : new Promise((resolve) => waiting.push(resolve));
    },
    close: () => new Promise((resolve) => sink.close(() => resolve())),
  };
}

describe('contract: the Relay groups, driven by hand (login off)', () => {
  let server: ComposedServer | undefined;
  let sink: Awaited<ReturnType<typeof outboundSink>> | undefined;
  let agent: { agentId: string; agentDir: string } | undefined;

  beforeAll(async () => {
    sink = await outboundSink();
    server = await bootComposedServer();
    const seeded = await setup(server, 'POST', '/api/test/seed-agent', {
      slot: 'shared',
      instance: `contract-${randomUUID().slice(0, 8)}`,
    });
    agent = { agentId: seeded.json.agentId as string, agentDir: seeded.json.agentDir as string };
  }, BOOT_HOOK_TIMEOUT_MS);
  afterAll(async () => {
    await server?.close();
    await sink?.close();
    if (agent) rmSync(agent.agentDir, { recursive: true, force: true });
  }, 30_000);

  it('sends console traffic to readers of /api/events, as relay_message', async () => {
    // `GET /api/relay/stream` is gone. The console messages it streamed by
    // default ride the global stream, where the Connections page reads them.
    const subject = `relay.human.console.contract-${randomUUID().slice(0, 8)}`;
    const data = await frameOn(server, 'relay_message', subject, async () => {
      const sent = await call(server, 'POST', '/api/relay/messages', {
        subject,
        payload: 'hello',
        from: 'relay.human.console',
      });
      expect(sent.status).toBe(200);
    });
    expect(JSON.parse(data).payload).toMatchObject({ subject, payload: 'hello' });
  });

  it('registers an endpoint, reads its inbox, and removes it', async () => {
    const subject = `contract.mailbox.${randomUUID().slice(0, 8)}`;
    const created = await call(server, 'POST', '/api/relay/endpoints', { subject });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ subject });
    const again = await call(server, 'POST', '/api/relay/endpoints', { subject });
    expect(again.status).toBe(400);
    expect(again.json).toEqual(
      problemBody('invalid_request', {
        detail: 'Couldn’t register that address. Check it, then try again.',
      })
    );
    await check(server, {
      path: '/api/relay/endpoints',
      expect: { status: 200, schema: z.array(z.object({ subject: z.string() }).loose()).min(1) },
    });
    await setup(server, 'POST', '/api/relay/messages', {
      subject,
      payload: { text: 'hello' },
      from: 'relay.human.console',
    });
    await check(server, {
      path: `/api/relay/endpoints/${subject}/inbox?status=all`,
      expect: {
        status: 200,
        schema: z.object({ messages: z.array(z.unknown()).min(1) }).loose(),
      },
    });
    await check(server, {
      method: 'DELETE',
      path: `/api/relay/endpoints/${subject}`,
      expect: { status: 200, body: { success: true } },
    });
    await check(server, {
      path: `/api/relay/endpoints/${subject}/inbox`,
      expect: { status: 404, body: ENDPOINT_NOT_FOUND },
    });
  });

  // P19 (spec `one-wake-and-watchers` §10.6): a webhook only sends. Its old
  // inbound path is the /api 404, and a message to its address still goes out.
  it('takes no post at the old webhook path, and still sends to its address', async () => {
    await setup(server, 'POST', '/api/relay/adapters', {
      type: 'webhook',
      id: HOOK_ID,
      enabled: true,
      config: { subject: HOOK_SUBJECT, outbound: { url: sink!.url, secret: HOOK_SECRET } },
    });
    await check(server, {
      path: `/api/relay/adapters/${HOOK_ID}`,
      expect: {
        status: 200,
        schema: z.object({ config: z.object({ id: z.literal(HOOK_ID) }).loose() }).loose(),
      },
    });
    await check(server, {
      method: 'POST',
      path: `/api/relay/webhooks/${HOOK_ID}`,
      headers: { 'content-type': 'application/json' },
      body: '{"event":"push"}',
      expect: { status: 404, body: NOT_FOUND },
    });
    const sent = sink!.next();
    await setup(server, 'POST', '/api/relay/messages', {
      subject: HOOK_SUBJECT,
      payload: { text: 'out to the hook' },
      from: 'relay.human.console',
    });
    const received = await sent;
    expect(JSON.parse(received.body)).toMatchObject({ text: 'out to the hook' });
    expect(received.headers['x-signature']).toBe(
      createHmac('sha256', HOOK_SECRET)
        .update(`${String(received.headers['x-timestamp'])}.${received.body}`)
        .digest('hex')
    );
  });

  it('makes a chat route for an agent, reads, tests, moves and deletes it', async () => {
    const created = await call(server, 'POST', '/api/relay/bindings', {
      adapterId: HOOK_ID,
      agentId: agent!.agentId,
      chatId: 'contract-chat',
      label: 'contract',
    });
    expect(created.status).toBe(201);
    const binding = created.json.binding as { id: string; agentId: string };
    expect(binding).toMatchObject({ agentId: agent!.agentId, chatId: 'contract-chat' });
    await check(server, {
      method: 'POST',
      path: '/api/relay/bindings',
      body: { adapterId: HOOK_ID, agentId: agent!.agentId, chatId: 'contract-chat' },
      expect: {
        status: 409,
        schema: problemWith('chat_already_bound').extend({
          conflict: z.object({ bindingId: z.literal(binding.id) }).loose(),
        }),
      },
    });
    await check(server, {
      method: 'POST',
      path: '/api/relay/bindings',
      body: { adapterId: HOOK_ID, agentId: 'contract-no-agent' },
      expect: {
        status: 400,
        body: UNKNOWN_AGENT,
      },
    });
    await check(server, {
      path: `/api/relay/bindings/${binding.id}`,
      expect: {
        status: 200,
        schema: z.object({ binding: z.object({ id: z.literal(binding.id) }).loose() }).strict(),
      },
    });
    // A change that widens is refused whole on the plain door, nothing applied (A1 ruling R6).
    await check(server, {
      method: 'PATCH',
      path: `/api/relay/bindings/${binding.id}`,
      body: { label: 'renamed', canInitiate: true },
      expect: { status: 403, schema: CHAT_ROUTE_WIDENS },
    });
    // The widening door runs it at once while no owner exists.
    await check(server, {
      method: 'POST',
      path: '/api/relay/bindings/widenings',
      body: { bindingId: binding.id, label: 'renamed', canInitiate: true },
      expect: {
        status: 200,
        schema: z.object({ binding: z.object({ label: z.literal('renamed') }).loose() }).strict(),
      },
    });
    await check(server, {
      method: 'POST',
      path: '/api/relay/bindings/widenings',
      body: { bindingId: binding.id, bridge: 'room', chatId: null },
      expect: {
        status: 400,
        body: problemBody('invalid_request', {
          detail: 'Pick one chat before turning this route into a channel.',
        }),
      },
    });
    await check(server, {
      method: 'POST',
      path: `/api/relay/bindings/${binding.id}/tests`,
      expect: {
        status: 200,
        headers: RATE_LIMIT_HEADERS,
        schema: z.object({ ok: z.boolean(), resolved: z.boolean(), latencyMs: z.number() }).loose(),
      },
    });
    await check(server, {
      method: 'PATCH',
      path: `/api/relay/bindings/${binding.id}`,
      body: { enabled: false },
      expect: { status: 200 },
    });
    await check(server, {
      method: 'POST',
      path: `/api/relay/bindings/${binding.id}/tests`,
      expect: {
        status: 409,
        body: problemBody('chat_route_paused', {
          detail: 'This chat route is paused. Resume it to run a test.',
        }),
      },
    });
    // A move is the widening door's (A1 ruling R6), at once while no owner exists.
    await check(server, {
      method: 'POST',
      path: '/api/relay/bindings/widenings',
      body: { bindingId: binding.id, agentId: agent!.agentId },
      expect: {
        status: 200,
        schema: z.object({ binding: z.object({ id: z.literal(binding.id) }).loose() }).strict(),
      },
    });
    await check(server, {
      method: 'POST',
      path: '/api/relay/bindings/widenings',
      body: { bindingId: 'contract-nobody', agentId: agent!.agentId },
      expect: { status: 404, body: BINDING_NOT_FOUND },
    });
    await check(server, {
      method: 'DELETE',
      path: `/api/relay/bindings/${binding.id}`,
      expect: { status: 200, body: { ok: true } },
    });
    await check(server, {
      path: `/api/relay/bindings/${binding.id}`,
      expect: { status: 404, body: BINDING_NOT_FOUND },
    });
  });

  it('records who changed a connection in the activity feed', async () => {
    const hook = {
      type: 'webhook',
      id: 'contract-agent-hook',
      config: {
        subject: 'relay.webhook.contract-agent',
        outbound: { url: sink!.url, secret: HOOK_SECRET },
      },
    };
    // An agent header that resolves to nobody may type no secret, with the stranger mark on by
    // default (DOR-4453 F2): the gate fails closed on a caller it can't place.
    await check(server, {
      method: 'POST',
      path: '/api/relay/adapters',
      headers: AGENT,
      body: hook,
      expect: {
        status: 403,
        schema: problemWith('forbidden'),
      },
    });
    await setup(server, 'POST', '/api/relay/adapters', hook);
    // Removing a connection is the person's alone (A1 ruling R6): an agent is refused.
    await check(server, {
      method: 'DELETE',
      path: '/api/relay/adapters/contract-agent-hook',
      headers: AGENT,
      expect: { status: 403, schema: problemWith('person_only') },
    });
    // With no owner yet, the person removes it at once, and the feed names them.
    await setup(server, 'DELETE', '/api/relay/adapters/contract-agent-hook');
    const feed = await setup(server, 'GET', '/api/activity?categories=relay');
    type Row = { eventType: string; resourceId: string; actorLabel: string };
    // One removal, by the person: the refused agent left no row.
    const removed = (feed.json.items as Row[]).filter(
      (r) => r.eventType === 'relay.adapter_removed' && r.resourceId === 'contract-agent-hook'
    );
    expect(removed.map((r) => r.actorLabel)).toEqual(['You']);
  });
});

describe('contract: the Relay groups with login on', () => {
  let server: ComposedServer | undefined;
  let cookie: Record<string, string>;

  beforeAll(async () => {
    server = await bootComposedServer();
    cookie = await ownerCookie(server);
    // Asking for a password is the owner's own act, after their step-up (DOR-3330).
    await setup(
      server,
      'PATCH',
      '/api/config',
      { auth: { enabled: true } },
      await stepUpAt(server!.baseUrl, 'a-long-password-1'),
      'a-long-password-1'
    );
  }, BOOT_HOOK_TIMEOUT_MS);
  afterAll(async () => {
    await server?.close();
  }, 30_000);

  it('refuses a caller with no credential at the session gate', async () => {
    for (const [method, url] of [
      ['GET', '/api/relay/messages'],
      ['POST', '/api/relay/messages'],
      ['GET', `/api/relay/messages/${UNKNOWN_MESSAGE_ID}/status`],
      ['GET', '/api/relay/endpoints'],
      ['GET', '/api/relay/adapters'],
      ['GET', '/api/relay/bindings'],
      ['POST', '/api/relay/bindings/x/tests'],
      ['GET', '/api/relay/unclaimed-chats'],
      ['GET', '/api/relay/not-a-route'],
    ] as const) {
      await check(server, { method, path: url, expect: { status: 401, schema: AUTH_REQUIRED } });
    }
  });

  it('answers the owner’s cookie', async () => {
    await check(server, {
      path: '/api/relay/messages',
      headers: cookie,
      expect: { status: 200, schema: MESSAGE_PAGE },
    });
    await check(server, {
      path: `/api/relay/messages/${UNKNOWN_MESSAGE_ID}/status`,
      headers: cookie,
      expect: {
        status: 404,
        headers: { 'cache-control': 'no-store' },
        body: RECEIPT_NOT_FOUND,
      },
    });
    await check(server, {
      method: 'POST',
      path: '/api/relay/webhooks/any-hook',
      headers: { ...cookie, 'content-type': 'application/json' },
      body: '{}',
      // The old inbound webhook path is gone, for the owner too (P19).
      expect: { status: 404, body: NOT_FOUND },
    });
    await check(server, {
      path: '/api/relay/unclaimed-chats',
      headers: cookie,
      expect: { status: 200, body: { chats: [] } },
    });
  });
});

contractSuite(
  'the Relay groups with Relay off',
  [
    {
      name: 'GET /messages does not exist',
      path: '/api/relay/messages',
      expect: { status: 404, body: NOT_FOUND },
    },
    {
      // A capability the mount serves (DOR-4978): its path is declared on every server.
      name: 'GET /adapters is not on this computer',
      path: '/api/relay/adapters',
      expect: { status: 404, schema: problemWith('unknown_capability') },
    },
    {
      // A capability the mount serves (DOR-4978), like /adapters above.
      name: 'GET /unclaimed-chats is not on this computer',
      path: '/api/relay/unclaimed-chats',
      expect: { status: 404, schema: problemWith('unknown_capability') },
    },
    {
      name: 'POST to the old webhook path does not exist',
      method: 'POST',
      path: '/api/relay/webhooks/any-hook',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      expect: { status: 404, body: NOT_FOUND },
    },
  ],
  { env: { DORKOS_RELAY_ENABLED: 'false' } }
);
