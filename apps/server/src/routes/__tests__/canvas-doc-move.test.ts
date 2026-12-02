/**
 * The canvas document reads on the capability mount (DOR-5595, PR 2 of 2),
 * beside the document streams, which still name their subscriber by hand
 * (`DocChannelHttp.actor` at read, on the request's facts):
 *
 * - **S-3, parity:** for every kind of caller, the stream names the caller the
 *   moved channel read names, behind the real `/api` chain. The stream path is
 *   the code the channel's hand route ran, so this is the hand route's answer
 *   beside the mount's.
 * - **S-2:** a signed-in account that isn't the owner is never the owner; the
 *   stream refuses the legacy MCP key and an approval retry; an agent with no
 *   binding is refused (on `/invoke`, and in the channel's own mapping).
 * - **Amendment 16's rows for the channel:** the binding is compared only, and
 *   never decides who calls; it is never written to a log or an answer.
 *
 * @vitest-environment node
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RequestListener } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { account, agents, createDb, runMigrations, user, type Db } from '@dorkos/db';
import { composedListener, withCanvasDocReads } from '../../http/__tests__/composed-listener.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { HonoApiDeps } from '../../http/hono-api.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import { RoomRepoStore } from '../../services/rooms/repo/room-repo-store.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import {
  composeDocChannelHttp,
  wireCallerLookups,
} from '../../services/canvas/doc-channel/__tests__/doc-channel-http.js';
import { agentCredentialDigest } from '../../services/core/capabilities/capability-definition.js';
import { ApprovalService } from '../../services/core/approvals/approval-service.js';
import { getAuth, initAuth, readOwnerAccount } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { markLegacyMcpKey } from '../../services/core/auth/programs/credential-marks.js';
import { networkSignInCookie } from '../../services/core/auth/__tests__/network-test-sign-in.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../services/core/agent-identity/agent-identity-service.js';
import { initBoundary } from '../../lib/boundary.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../env.js';

const HOST = `localhost:${env.DORKOS_PORT}`;
const ORIGIN = `http://${HOST}`;
const INGRESS = 'x-test-ingress';
const PASSWORD = 'made-up-staple';
const OWNER = { email: 'owner' + '@' + 'canvas-move.example.test', password: PASSWORD };
const MADE_UP_APPROVAL = 'dork_approval_made-up';

/** How one request arrives. */
interface Caller {
  loginOn?: boolean;
  cookie?: string;
  bearer?: string;
  agent?: string;
  approval?: string;
  wifi?: boolean;
}

const app = swappableServer();
const streams = swappableServer();
const deps: HonoApiDeps = {};
let dir: string;
let db: Db;
let http: ReturnType<typeof composeDocChannelHttp>;
let undoNames: () => void;
let documentId: string;
let ownerId: string;
const tokens: Record<'own' | 'other' | 'revoked', string> = { own: '', other: '', revoked: '' };
const cookies = { owner: '', wifi: '', other: '' };
const keys = { owner: '', other: '', legacy: '' };

/** Mark a request that came from the network, as the network listener does. */
function marked(listener: RequestListener): RequestListener {
  return (req, res) => {
    if (req.headers[INGRESS] === 'wifi') markIngress(req, 'wifi');
    listener(req, res);
  };
}

/** What the document streams ask for each subscriber: the channel's actor, at read. */
function streamProbe(): Hono<ApiEnv> {
  return new Hono<ApiEnv>().get('/', (c) => {
    try {
      return c.json({ actor: http.actor(honoRequestFacts(c), 'read').principal.claims.kind });
    } catch (error) {
      return c.json({ refused: (error as { code?: unknown }).code });
    }
  });
}

function send(server: 'app' | 'streams', method: 'get' | 'post', url: string, caller: Caller) {
  configManager.set('auth', { enabled: caller.loginOn === true });
  const target = server === 'app' ? app.server : streams.server;
  const req = request(target)[method](url).set('Host', HOST).set('Origin', ORIGIN);
  if (caller.cookie) req.set('Cookie', caller.cookie);
  if (caller.bearer) req.set('Authorization', `Bearer ${caller.bearer}`);
  if (caller.agent) req.set('X-DorkOS-Agent', caller.agent);
  if (caller.approval) req.set('X-DorkOS-Approval', caller.approval);
  if (caller.wifi) req.set(INGRESS, 'wifi');
  return req;
}

/** The stream's verdict and the moved channel read's status, for one caller. */
async function both(caller: Caller): Promise<{ stream: unknown; channel: number }> {
  const stream = (await send('streams', 'get', '/api/stream-probe', caller)).body;
  const channel = (await send('app', 'get', `/api/canvas/docs/${documentId}/channel`, caller))
    .status;
  return { stream, channel };
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-move-'));
  initConfigManager(dir);
  await initBoundary(dir);
  db = createDb(path.join(dir, 'dork.db'));
  runMigrations(db);
  initAuth(db, dir);
  const rooms = createRoomSubsystem({ db });
  setRoomService(rooms.service);
  http = composeDocChannelHttp({
    db,
    documents: rooms.canvasDocuments,
    rooms: rooms.service,
    roomStore: rooms.store,
    roomRepos: new RoomRepoStore(db, dir),
    approvals: new ApprovalService(db),
    installationId: 'test-install',
  });
  deps.docChannel = http;
  app.mount(marked(composedListener(new MainRequestAdmission(), withCanvasDocReads(deps))));
  streams.mount(marked(honoGroupListener({ path: '/api/stream-probe', routes: streamProbe() })));
  const identity = initAgentIdentityService(db);
  const now = new Date().toISOString();
  const projects: Record<string, string> = {};
  for (const name of ['own', 'other', 'revoked'] as const) {
    projects[name] = fs.mkdtempSync(path.join(dir, `${name}-`));
    db.insert(agents)
      .values({
        id: `agent-${name}`,
        name,
        runtime: 'claude-code',
        projectPath: projects[name],
        registeredAt: now,
        updatedAt: now,
      })
      .run();
    tokens[name] = await identity.mint({ agentPath: projects[name], displayName: name });
  }
  await identity.revoke(projects.revoked);
  undoNames = wireCallerLookups(db);

  const auth = getAuth()!;
  const signUp = await auth.api.signUpEmail({
    body: { ...OWNER, name: 'Northwind owner' },
    asResponse: true,
  });
  expect(signUp.status).toBe(200);
  cookies.owner = signUp.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  const owner = readOwnerAccount()!;
  ownerId = owner.id;
  keys.owner = (await auth.api.createApiKey({ body: { userId: owner.id, name: 'owner' } })).key;
  const shared = await auth.api.createApiKey({ body: { userId: owner.id, name: 'shared' } });
  markLegacyMcpKey(db, shared.id);
  keys.legacy = shared.key;
  // A second account, signed in with its own session; later than the owner's, so not the owner.
  const later = new Date(Date.now() + 60_000);
  db.insert(user)
    .values({
      id: 'user_other',
      name: 'Other',
      email: 'other' + '@' + 'canvas-move.example.test',
      createdAt: later,
      updatedAt: later,
    })
    .run();
  const credential = db.select().from(account).get()!;
  db.insert(account)
    .values({ ...credential, id: randomUUID(), accountId: 'user_other', userId: 'user_other' })
    .run();
  const signIn = await send('app', 'post', '/api/auth/sign-in/email', {}).send({
    email: 'other' + '@' + 'canvas-move.example.test',
    password: PASSWORD,
  });
  expect(signIn.status).toBe(200);
  cookies.other = (signIn.headers['set-cookie'] as unknown as string[])
    .map((value) => value.split(';')[0])
    .join('; ');
  keys.other = (await auth.api.createApiKey({ body: { userId: 'user_other', name: 'other' } })).key;
  cookies.wifi = await networkSignInCookie(auth, HOST);

  // A room's document the agent `own` is in: an agent reaches a document over HTTP only so.
  const author = rooms.authors.bindOwner(owner.id).id;
  const room = rooms.service.createRoom(
    { kind: 'channel', title: 'Shared', members: [], agentPaths: [projects.own] },
    viewerOf(rooms.service, author)
  );
  documentId = rooms.canvas.open(`room:${room.id}`, author, {
    type: 'url',
    url: 'https://example.test/shared',
  }).id;
}, 60_000);

afterAll(() => {
  undoNames();
  configManager.set('auth', { enabled: false });
  resetAgentIdentityService();
  db.$client.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const OPERATOR = { actor: 'operator' };
const AGENT = { actor: 'agent' };
const NOT_OWNER = { refused: 'CANVAS_DOCUMENT_NOT_FOUND' };
const UNVERIFIED = { refused: 'AGENT_IDENTITY_UNVERIFIED' };

describe('the document stream and the moved channel read name the same caller (S-3)', () => {
  it('names the owner: the person, the owner’s network device and the owner’s key', async () => {
    expect(await both({ loginOn: true, cookie: cookies.owner })).toEqual({
      stream: OPERATOR,
      channel: 200,
    });
    expect(await both({ loginOn: true, cookie: cookies.wifi, wifi: true })).toEqual({
      stream: OPERATOR,
      channel: 200,
    });
    expect(await both({ loginOn: true, bearer: keys.owner })).toEqual({
      stream: OPERATOR,
      channel: 200,
    });
    expect(await both({})).toEqual({ stream: OPERATOR, channel: 200 });
  });

  it('never names the owner for a signed-in account that isn’t the owner, or its key (S-2)', async () => {
    expect(await both({ loginOn: true, cookie: cookies.other })).toEqual({
      stream: NOT_OWNER,
      channel: 404,
    });
    expect(await both({ loginOn: true, bearer: keys.other })).toEqual({
      stream: NOT_OWNER,
      channel: 404,
    });
  });

  it('refuses the legacy MCP key and an approval retry on the stream as on the read (S-2)', async () => {
    expect(await both({ loginOn: true, bearer: keys.legacy })).toEqual({
      stream: NOT_OWNER,
      channel: 404,
    });
    expect(await both({ approval: MADE_UP_APPROVAL })).toEqual({ stream: NOT_OWNER, channel: 404 });
    expect(
      await both({ loginOn: true, cookie: cookies.owner, approval: MADE_UP_APPROVAL })
    ).toEqual({ stream: NOT_OWNER, channel: 404 });
  });

  it('names an agent as itself, and refuses a token that does not verify', async () => {
    expect(await both({ agent: tokens.own })).toEqual({ stream: AGENT, channel: 200 });
    // Another agent is itself too; the document then refuses it, as it is in no room here.
    expect(await both({ agent: tokens.other })).toEqual({ stream: AGENT, channel: 404 });
    expect(await both({ agent: tokens.revoked })).toEqual({ stream: UNVERIFIED, channel: 401 });
  });
});

describe('an agent’s binding on the moved reads (amendment 16)', () => {
  const invoke = (caller: Caller) =>
    send('app', 'post', '/api/capabilities/canvas.read_doc_channel/invoke', caller).send({
      id: documentId,
    });

  it('refuses an agent with no binding: on /invoke, which sets none (S-2)', async () => {
    const res = await invoke({ agent: tokens.own });
    expect({ status: res.status, code: res.body.code }).toEqual({
      status: 404,
      code: 'not_found',
    });
    // The person and the owner's key read there as on the REST path; the legacy key never.
    expect((await invoke({ loginOn: true, cookie: cookies.owner })).status).toBe(200);
    expect((await invoke({ loginOn: true, bearer: keys.owner })).status).toBe(200);
    expect((await invoke({ loginOn: true, bearer: keys.legacy })).status).toBe(404);
    expect((await invoke({ approval: MADE_UP_APPROVAL })).status).toBe(404);
  });

  it('refuses an agent principal with no binding in the channel’s own mapping (S-2)', () => {
    expect(() => http.actorOf({ kind: 'agent', agentId: 'agent-own' }, undefined)).toThrow();
  });

  it('compares the binding only: it never makes, changes or widens a caller', async () => {
    const own = agentCredentialDigest(tokens.own);
    const other = agentCredentialDigest(tokens.other);
    // Nobody, or another account's key, with a live agent's binding beside it, is still refused.
    expect(() => http.actorOf(undefined, own)).toThrow();
    expect(() =>
      http.actorOf({ kind: 'program', accountId: 'user_other', keyId: 'key-other' }, own)
    ).toThrow();
    // The person stays the owner whatever binding rides beside them.
    expect(http.actorOf({ kind: 'person', accountId: ownerId }, own).principal.claims.kind).toBe(
      'operator'
    );
    // An agent bound to another agent's token stays the agent `context.caller` named, and the
    // channel refuses it: the binding is compared with the token it was handed, and differs.
    const crossed = http.actorOf({ kind: 'agent', agentId: 'agent-own' }, other);
    expect(crossed.principal.claims).toMatchObject({ kind: 'agent', agentId: 'agent-own' });
    await expect(http.service.replay(documentId, crossed)).rejects.toThrow();
    const bound = http.actorOf({ kind: 'agent', agentId: 'agent-own' }, own);
    await expect(http.service.replay(documentId, bound)).resolves.toBeDefined();
  });

  it('never writes the binding to a log or an answer', async () => {
    const spies = (['info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(logger, level)
    );
    const answers = [
      await send('app', 'get', `/api/canvas/docs/${documentId}/channel`, { agent: tokens.own }),
      await send('app', 'get', `/api/canvas/docs/${documentId}/channel`, { agent: tokens.other }),
      await send('app', 'get', `/api/canvas/docs/${documentId}/routes`, { agent: tokens.own }),
      await send('app', 'get', `/api/canvas/docs/${documentId}/file-saves`, { agent: tokens.own }),
    ];
    const written = JSON.stringify([
      answers.map((res) => [res.headers, res.text]),
      spies.map((spy) => spy.mock.calls),
    ]);
    for (const token of [tokens.own, tokens.other]) {
      expect(written).not.toContain(agentCredentialDigest(token));
      expect(written).not.toContain(token);
    }
    for (const spy of spies) spy.mockRestore();
  });
});

describe('another account’s session on the writes with no person bar', () => {
  it('is never the owner: the events write and the save recovery refuse it', async () => {
    const caller = { loginOn: true, cookie: cookies.other };
    const owner = http.actorOf({ kind: 'person', accountId: ownerId }, undefined);
    const { incarnation } = await http.service.replay(documentId, owner);
    const events = await send('app', 'post', `/api/canvas/docs/${documentId}/events`, caller).send({
      v: 1,
      id: randomUUID(),
      type: 'task.changed',
      payload: {},
    });
    const recover = await send(
      'app',
      'post',
      `/api/canvas/docs/${documentId}/file-saves/${randomUUID()}/recover`,
      caller
    ).send({ expectedIncarnation: incarnation });
    expect([events, recover].map((res) => ({ status: res.status, code: res.body.code }))).toEqual([
      { status: 404, code: 'not_found' },
      { status: 404, code: 'not_found' },
    ]);
  });
});

describe('a person’s own reads stay the owner’s', () => {
  it('reads the routes as the owner, never as another account', async () => {
    const url = `/api/canvas/docs/${documentId}/routes`;
    expect((await send('app', 'get', url, { loginOn: true, cookie: cookies.owner })).status).toBe(
      200
    );
    expect((await send('app', 'get', url, { loginOn: true, cookie: cookies.other })).status).toBe(
      404
    );
  });
});
