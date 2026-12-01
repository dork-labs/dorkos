/**
 * @vitest-environment node
 *
 * The front door's own cookies never reach anything on a hub (DOR-5573). The
 * hosted front door removes `__Host-dorkos-door` and `__Host-dorkos-door-n`
 * before it forwards a request; as a backstop the hub drops both itself, on a
 * request and on a socket upgrade, before a handler, an extension or the auth
 * stack reads it. Real sockets, because the views that matter are the ones
 * Node and the Hono adapter build from the wire.
 */
import { once } from 'node:events';
import http, { type IncomingMessage, type Server } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { FRONT_DOOR_COOKIE_NAMES } from '@dork-labs/cloud-api';

import { env } from '../../env.js';
import {
  resetHubServingStateForTests,
  setHubServingState,
} from '../../services/core/hub/hub-serving.js';
import type { ApiEnv } from '../api-chain.js';
import { createFrontDoorServer } from '../front-door.js';

/** The front door's proof this test hub serves behind. */
const PROOF = { header: 'x-test-hub-proof', secret: 'p'.repeat(40) };

/** The one address the test hub answers to. */
const HOST = `localhost:${env.DORKOS_PORT}`;

beforeEach(() => {
  env.DORKOS_SERVER_ROLE = 'computer';
  setHubServingState({
    state: 'serving',
    assignment: {
      state: 'assigned',
      assignmentId: 'asg_door_cookies',
      assignedAt: '2026-11-30T10:00:00Z',
      ownerAccountId: 'acct_door_cookies',
      issuer: 'https://accounts.example.test',
      address: `http://${HOST}`,
      frontDoorProof: PROOF,
    },
  });
  env.DORKOS_SERVER_ROLE = 'hub';
});

/** What a browser behind the hosted front door could send, if it failed to strip. */
const SENT =
  '__Host-dorkos-door=session; theme=dark; __Host-dorkos-door-n=nonce; __Host-better-auth.session_token=real';

/** Every `Cookie` line a request carries in its raw headers. */
function rawCookieLines(req: IncomingMessage): string[] {
  const lines: string[] = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i]!.toLowerCase() === 'cookie') lines.push(req.rawHeaders[i + 1]!);
  }
  return lines;
}

/** Every view of the request's cookies a reader on the hub could use. */
interface SeenCookies {
  /** The Fetch request's header: what Hono handlers and the auth stack read. */
  fetch: string | null;
  /** Node's parsed header: what an extension router on the raw request reads. */
  node: string | null;
  /** The raw header lines Node was given. */
  raw: string[];
}

/** A hub app whose one route reports every view of the request's cookies. */
function reportingApp(): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  app.get('/seen', (c) => {
    const incoming = (c.env as { incoming: IncomingMessage }).incoming;
    const seen: SeenCookies = {
      fetch: c.req.header('cookie') ?? null,
      node: incoming.headers.cookie ?? null,
      raw: rawCookieLines(incoming),
    };
    return c.json(seen);
  });
  return app;
}

const servers: Server[] = [];

afterEach(async () => {
  env.DORKOS_SERVER_ROLE = 'computer';
  resetHubServingStateForTests();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/** Serve the reporting app through the front door; upgrades report to `onUpgrade`. */
async function serve(onUpgrade?: (seen: SeenCookies) => void): Promise<number> {
  const server = createFrontDoorServer(reportingApp());
  servers.push(server);
  // After the front door's own upgrade listener, as the upgrade router is.
  server.on('upgrade', (req: IncomingMessage, socket: net.Socket) => {
    onUpgrade?.({ fetch: null, node: req.headers.cookie ?? null, raw: rawCookieLines(req) });
    socket.destroy();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

/** Ask for `/seen` with `cookie`, and return what the hub saw. */
async function seenOnRequest(port: number, cookie: string): Promise<SeenCookies> {
  const req = http.request({
    host: '127.0.0.1',
    port,
    path: '/seen',
    headers: { host: HOST, cookie, [PROOF.header]: PROOF.secret },
  });
  req.end();
  const [res] = (await once(req, 'response')) as [IncomingMessage];
  let body = '';
  res.setEncoding('utf8').on('data', (chunk: string) => (body += chunk));
  await once(res, 'end');
  expect(res.statusCode, body).toBe(200);
  return JSON.parse(body) as SeenCookies;
}

/** Send a WebSocket upgrade with `cookie`, and return what the upgrade saw. */
async function seenOnUpgrade(cookie: string): Promise<SeenCookies> {
  let seen: SeenCookies | undefined;
  const port = await serve((s) => (seen = s));
  const socket = net.connect(port, '127.0.0.1');
  socket.end(
    [
      'GET /ws/anything HTTP/1.1',
      `Host: ${HOST}`,
      `${PROOF.header}: ${PROOF.secret}`,
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      `Cookie: ${cookie}`,
      '',
      '',
    ].join('\r\n')
  );
  socket.resume();
  await once(socket, 'close');
  expect(seen).toBeDefined();
  return seen!;
}

/** Whether any view still names either front-door cookie. */
function namesADoorCookie(seen: SeenCookies): boolean {
  const views = [seen.fetch ?? '', seen.node ?? '', ...seen.raw];
  return views.some((view) => FRONT_DOOR_COOKIE_NAMES.some((name) => view.includes(`${name}=`)));
}

describe('on a hub, the front door`s cookies reach nothing', () => {
  // A test build's sign-in cookies are not Secure, so the hub keeps the
  // `__Host-` name here (that renaming is pinned in hub-cookies.test.ts); the
  // drop holds in every build.
  it('on a request: handlers, the auth stack and extensions see neither', async () => {
    const seen = await seenOnRequest(await serve(), SENT);
    expect(namesADoorCookie(seen)).toBe(false);
    expect(seen.fetch).toBe('theme=dark; __Host-better-auth.session_token=real');
    expect(seen.node).toBe(seen.fetch);
    expect(seen.raw).toEqual([seen.fetch]);
  });

  it('on a socket upgrade: the upgrade router sees neither', async () => {
    const seen = await seenOnUpgrade(SENT);
    expect(namesADoorCookie(seen)).toBe(false);
    expect(seen.node).toBe('theme=dark; __Host-better-auth.session_token=real');
    expect(seen.raw).toEqual([seen.node]);
  });

  it('removes the header when the front door`s cookies were all it held', async () => {
    const seen = await seenOnRequest(
      await serve(),
      '__Host-dorkos-door=session; __Host-dorkos-door-n=nonce'
    );
    expect(seen).toEqual({ fetch: null, node: null, raw: [] });
  });
});

describe('on a person`s own computer', () => {
  it('leaves the cookies as they came', async () => {
    env.DORKOS_SERVER_ROLE = 'computer';
    const seen = await seenOnRequest(await serve(), SENT);
    expect(seen.node).toBe(SENT);
  });
});
