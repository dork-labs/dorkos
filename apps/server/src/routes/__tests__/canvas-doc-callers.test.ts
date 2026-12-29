/**
 * Who each kind of caller is to the canvas document routes (DOR-5595): the
 * document channel's one caller function (`DocChannelHttp.actor`), at the
 * route's access, behind the real `/api` chain. It takes the same caller as
 * every other route (the order `context.caller` is built by, and the room routes' ladder):
 *
 * - the person and the owner's network device act as the owner;
 * - an agent token acts as its own agent, bound to that token;
 * - a revoked agent token is refused: `401` on the document reads, the file-save
 *   read's own "not available", and the gate's `403` on the two writes;
 * - an owner-account program key reads as the owner and never writes;
 * - another account's key and an approval token are never the owner;
 * - once an owner exists, a write with no person session is refused, as rooms refuse it.
 *
 * Each row pins a read (`GET .../channel`), the events write, the file-save
 * evidence read and the file-save recovery write.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RequestListener } from 'node:http';
import { randomUUID } from 'node:crypto';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations, agents, sessionMetadata, user, type Db } from '@dorkos/db';
import { composedListener, withCanvasDocReads } from '../../http/__tests__/composed-listener.js';
import type { HonoApiDeps } from '../../http/hono-api.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import { RoomRepoStore } from '../../services/rooms/repo/room-repo-store.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import {
  composeDocChannelHttp,
  wireCallerLookups,
} from '../../services/canvas/doc-channel/__tests__/doc-channel-http.js';
import { ApprovalService } from '../../services/core/approvals/approval-service.js';
import { getAuth, initAuth, readOwnerAccount } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { networkSignInCookie } from '../../services/core/auth/__tests__/network-test-sign-in.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../services/core/agent-identity/agent-identity-service.js';
import { createServerPrincipal } from '../../services/connectors/principal/server-principal.js';
import { initBoundary } from '../../lib/boundary.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../env.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';

// Spec right, setup changes (§8.7): this file tests each door's own answer to a key, so its key
// reaches all chats and has Full autonomy.
beforeEach(() => everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']));
afterEach(() => installProgramReach(null));

const HOST = `localhost:${env.DORKOS_PORT}`;
const ORIGIN = `http://${HOST}`;
const INGRESS = 'x-test-ingress';
const OWNER = { email: 'owner' + '@' + 'canvas-callers.example.test', password: 'made-up-staple' };

/** How one request arrives. */
interface Caller {
  loginOn?: boolean;
  cookie?: string;
  bearer?: string;
  agent?: string;
  approval?: string;
  lan?: boolean;
}

/**
 * What a route answered: its status and problem code, and for a refused
 * file-save check the reason the route logged (a refused caller and a missing
 * save both answer "not available"; only the log tells them apart).
 */
type Answer = { status: number; code?: string; reason?: string | null };

const fixture = swappableServer();
let undoNames: () => void = () => undefined;
const deps: HonoApiDeps = {};
let dir: string;
let db: Db;
let approvals: ApprovalService;
let http: ReturnType<typeof composeDocChannelHttp>;
let rooms: ReturnType<typeof createRoomSubsystem>;
let documentId: string;
let incarnation: unknown;
const saveChecks = vi.spyOn(logger, 'info');
const projects: Record<'own' | 'other' | 'revoked', string> = { own: '', other: '', revoked: '' };
const tokens: Record<'own' | 'other' | 'revoked', string> = { own: '', other: '', revoked: '' };

function send(method: 'get' | 'post', url: string, caller: Caller, body?: object) {
  configManager.set('auth', { enabled: caller.loginOn === true });
  const req = request(fixture.server)[method](url).set('Host', HOST).set('Origin', ORIGIN);
  if (caller.cookie) req.set('Cookie', caller.cookie);
  if (caller.bearer) req.set('Authorization', `Bearer ${caller.bearer}`);
  if (caller.agent) req.set('X-DorkOS-Agent', caller.agent);
  if (caller.approval) req.set('X-DorkOS-Approval', caller.approval);
  if (caller.lan) req.set(INGRESS, 'lan');
  return body ? req.send(body) : req;
}

const docs = () => `/api/canvas/docs/${documentId}`;
const event = () => ({ v: 1 as const, id: randomUUID(), type: 'task.changed', payload: {} });

/** The four routes, as one caller. */
async function routes(caller: Caller): Promise<Record<string, Answer>> {
  const answer = async (
    sent: Promise<{ status: number; body: { code?: string } }>
  ): Promise<Answer> => {
    saveChecks.mockClear();
    const res = await sent;
    if (res.status < 400) return { status: res.status };
    const logged = saveChecks.mock.calls.find(
      ([line]) => line === '[file-saves] a document save check refused'
    );
    const reason = (logged?.[1] as { reason?: string | null } | undefined)?.reason;
    return { status: res.status, code: res.body.code, ...(logged ? { reason } : {}) };
  };
  return {
    channel: await answer(send('get', `${docs()}/channel`, caller)),
    events: await answer(send('post', `${docs()}/events`, caller, event())),
    fileSaves: await answer(send('get', `${docs()}/file-saves`, caller)),
    recover: await answer(
      send('post', `${docs()}/file-saves/${randomUUID()}/recover`, caller, {
        expectedIncarnation: incarnation,
      })
    ),
  };
}

/** The channel read through `/invoke`, which sets no agent binding (amendment 16). */
async function invokeChannel(caller: Caller): Promise<Answer> {
  const res = await send('post', '/api/capabilities/canvas.read_doc_channel/invoke', caller, {
    id: documentId,
  });
  return res.status < 400 ? { status: res.status } : { status: res.status, code: res.body.code };
}

/** Both writes through `/invoke`, which names nobody to the document channel. */
async function invokeWrites(caller: Caller): Promise<Answer[]> {
  const answers: Answer[] = [];
  for (const [id, input] of [
    ['canvas.send_doc_event', { event: event() }],
    [
      'canvas.recover_doc_file_save',
      { eventId: randomUUID(), recovery: { expectedIncarnation: incarnation } },
    ],
  ] as const) {
    const url = `/api/capabilities/${id}/invoke`;
    const res = await send('post', url, caller, { id: documentId, ...input });
    answers.push({ status: res.status, code: res.body.code });
  }
  return answers;
}

/** Refused as the caller it is, before anything about the document is read. */
const REFUSED = { status: 404, code: 'not_found' };
const SAVES_REFUSED = { ...REFUSED, reason: 'not_operator' };
/** What every caller kind but the owner gets from all four routes. */
const ALL_REFUSED = {
  channel: REFUSED,
  events: REFUSED,
  fileSaves: SAVES_REFUSED,
  recover: SAVES_REFUSED,
};
/** The person's own answers: both reads and the write pass; recovery finds no such save. */
const OWNER_ANSWERS = {
  channel: { status: 200 },
  events: { status: 201 },
  fileSaves: { status: 200 },
  recover: { ...REFUSED, reason: null },
};
/** The key table's refusal: no key may make either write, whatever its level. */
const NOT_FOR_KEYS = { status: 403, code: 'person_only' };
const NEEDS_SESSION = { status: 401, code: 'person_session_required' };
/** The gate's refusal of an agent whose access was turned off, before either write runs. */
const BLOCKED = { status: 403, code: 'forbidden' };
const UNVERIFIED = { status: 401, code: 'agent_identity_unverified' };

/** Open the install: a real database, auth, rooms, three agents and one chat's local document. */
async function install(): Promise<void> {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-callers-'));
  initConfigManager(dir);
  await initBoundary(dir);
  db = createDb(path.join(dir, 'dork.db'));
  runMigrations(db);
  initAuth(db, dir);
  rooms = createRoomSubsystem({ db });
  setRoomService(rooms.service);
  approvals = new ApprovalService(db);
  http = composeDocChannelHttp({
    db,
    documents: rooms.canvasDocuments,
    rooms: rooms.service,
    roomStore: rooms.store,
    roomRepos: new RoomRepoStore(db, dir),
    approvals,
    installationId: 'test-install',
  });
  deps.docChannel = http;
  const listener = composedListener(new MainRequestAdmission(), withCanvasDocReads(deps));
  const marked: RequestListener = (req, res) => {
    if (req.headers[INGRESS] === 'lan') markIngress(req, 'lan');
    listener(req, res);
  };
  fixture.mount(marked);
  const identity = initAgentIdentityService(db);
  const now = new Date().toISOString();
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
  // The mount names the owner and an agent token's agent as boot does.
  undoNames = wireCallerLookups(db);
  const sessionId = randomUUID();
  db.insert(sessionMetadata)
    .values({ sessionId, runtime: 'claude-code', agentPath: projects.own, createdAt: now })
    .run();
  const source = path.join(projects.own, 'tasks.md');
  fs.writeFileSync(source, 'Tasks');
  documentId = rooms.canvas.open(
    `session:${sessionId}`,
    'owner',
    { type: 'file', sourcePath: source },
    {
      tree: {
        resolvedCwd: projects.own,
        treeKind: 'agent-cwd',
        sourceLabel: null,
        aheadOfMain: null,
      },
    }
  ).id;
  const discovered = await send('get', `${docs()}/file-saves`, {});
  expect(discovered.status).toBe(200);
  incarnation = discovered.body.incarnation;
}

/** An approval the person granted, with its token: once unused, once after its one use. */
function approvalTokens(): { unused: string; used: string } {
  const owner = readOwnerAccount();
  const actor = {
    surface: 'http' as const,
    principal: createServerPrincipal({
      kind: 'operator',
      owner: owner
        ? { kind: 'user', userId: owner.id }
        : { kind: 'local_install', installationId: 'test-install' },
    }),
  };
  http.grants.configure(
    documentId,
    {
      routes: [
        {
          id: 'tasks',
          on: 'task.*',
          to: 'agent:owner',
          turn: { mode: 'coalesce', windowMs: 1000, maxBatch: 100 },
        },
      ],
    },
    actor,
    'agent-own'
  );
  const ask = {
    documentId,
    routeId: 'tasks',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
  const pending = () => {
    const held = http.grants.grant(ask, actor);
    if (held.kind !== 'approval_required') throw new Error('Expected an approval.');
    approvals.grant(held.ticket.approvalId);
    return held.ticket.token;
  };
  const used = pending();
  if (http.grants.grant(ask, actor, used).kind !== 'granted') throw new Error('Expected a grant.');
  http.grants.revokeRoute(documentId, 'tasks', actor);
  return { unused: pending(), used };
}

function teardown(): void {
  undoNames();
  configManager.set('auth', { enabled: false });
  resetAgentIdentityService();
  db.$client.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

/** The signed-up owner, as the document channel knows them. */
const ownerActor = () => ({
  surface: 'http' as const,
  principal: createServerPrincipal({
    kind: 'operator',
    owner: { kind: 'user', userId: readOwnerAccount()!.id },
  }),
});

/**
 * Switch the four routes to a room's document the agent `own` is in. An agent
 * reaches a document over HTTP only through a room it is a member of.
 */
async function useRoomDocument(): Promise<void> {
  const owner = rooms.authors.bindOwner(readOwnerAccount()!.id).id;
  const room = rooms.service.createRoom(
    { kind: 'channel', title: 'Shared', members: [], agentPaths: [projects.own] },
    viewerOf(rooms.service, owner)
  );
  documentId = rooms.canvas.open(`room:${room.id}`, owner, {
    type: 'url',
    url: 'https://example.test/shared',
  }).id;
  incarnation = (await http.service.replay(documentId, ownerActor())).incarnation;
}

describe('canvas document callers, before anyone owns this install', () => {
  beforeAll(install, 60_000);
  afterAll(teardown);

  it('lets the person at this computer read and write, with no session', async () => {
    expect(await routes({})).toEqual(OWNER_ANSWERS);
  });

  it('never makes an approval token the owner', async () => {
    const { unused, used } = approvalTokens();
    for (const approval of [unused, used, 'dork_approval_made-up'])
      expect(await routes({ approval })).toEqual(ALL_REFUSED);
  });

  it('refuses a revoked agent token', async () => {
    expect(await routes({ agent: tokens.revoked })).toEqual({
      channel: UNVERIFIED,
      events: BLOCKED,
      fileSaves: SAVES_REFUSED,
      recover: BLOCKED,
    });
  });

  it('refuses an agent token it can’t verify, and never as a save the caller may see', async () => {
    expect(await routes({ agent: 'made-up-agent-token' })).toEqual({
      channel: UNVERIFIED,
      events: UNVERIFIED,
      fileSaves: SAVES_REFUSED,
      recover: SAVES_REFUSED,
    });
  });

  it('refuses a file-save recovery that carries a query, and keeps its answers out of caches', async () => {
    const recover = `${docs()}/file-saves/${randomUUID()}/recover`;
    const body = { expectedIncarnation: incarnation };
    const queried = await send('post', `${recover}?path=made-up`, {}, body);
    expect([queried.status, queried.body.detail]).toEqual([
      400,
      'That save recovery request isn’t valid.',
    ]);
    const plain = await send('post', recover, {}, body);
    expect(plain.status).toBe(404);
    for (const res of [queried, plain]) expect(res.headers['cache-control']).toBe('no-store');
  });

  it('reads through /invoke as the person at this computer, and refuses a revoked token', async () => {
    expect(await invokeChannel({})).toEqual({ status: 200 });
    expect(await invokeChannel({ agent: tokens.revoked })).toEqual(UNVERIFIED);
  });
});

describe('canvas document callers, once an owner exists', () => {
  let cookie = '';
  let networkCookie = '';
  let ownerKey = '';
  let otherKey = '';

  beforeAll(async () => {
    await install();
    const auth = getAuth()!;
    const signUp = await auth.api.signUpEmail({
      body: { ...OWNER, name: 'Northwind owner' },
      asResponse: true,
    });
    expect(signUp.status).toBe(200);
    cookie = signUp.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    const owner = readOwnerAccount()!;
    ownerKey = (await auth.api.createApiKey({ body: { userId: owner.id, name: 'owner key' } })).key;
    db.insert(user)
      .values({
        id: 'user_other',
        name: 'Other',
        email: 'other' + '@' + 'canvas-callers.example.test',
        // Later than the owner's, so the owner stays the first account.
        createdAt: new Date(Date.now() + 60_000),
        updatedAt: new Date(Date.now() + 60_000),
      })
      .run();
    otherKey = (await auth.api.createApiKey({ body: { userId: 'user_other', name: 'other' } })).key;
    networkCookie = await networkSignInCookie(auth, HOST);
  }, 60_000);
  afterAll(teardown);

  it('lets the person, signed in, read and write', async () => {
    expect(await routes({ loginOn: true, cookie })).toEqual(OWNER_ANSWERS);
  });

  it('writes on the document’s own paths only: /invoke refuses the person and an agent', async () => {
    const before = (await http.service.replay(documentId, ownerActor())).highWatermark;
    for (const caller of [{ loginOn: true, cookie }, { agent: tokens.own }]) {
      const answers = await invokeWrites(caller);
      expect(answers.map(({ status }) => status)).toEqual([501, 501]);
    }
    expect((await http.service.replay(documentId, ownerActor())).highWatermark).toBe(before);
  });

  it("lets the owner's network device read and write the document", async () => {
    const network = await routes({ loginOn: true, cookie: networkCookie, lan: true });
    expect(network.channel).toEqual({ status: 200 });
    expect(network.events).toEqual({ status: 201 });
  });

  it('refuses a write with no person session, as rooms do, and still lets it read', async () => {
    expect(await routes({})).toEqual({
      channel: { status: 200 },
      events: NEEDS_SESSION,
      fileSaves: { status: 200 },
      recover: NEEDS_SESSION,
    });
  });

  it("reads with the owner's key, as its account, and never writes with it", async () => {
    expect(await routes({ loginOn: true, bearer: ownerKey })).toEqual({
      channel: { status: 200 },
      events: NOT_FOR_KEYS,
      fileSaves: { status: 200 },
      recover: NOT_FOR_KEYS,
    });
  });

  it("never makes another account's key the owner", async () => {
    expect(await routes({ loginOn: true, bearer: otherKey })).toEqual({
      channel: REFUSED,
      events: NOT_FOR_KEYS,
      fileSaves: SAVES_REFUSED,
      recover: NOT_FOR_KEYS,
    });
  });

  it("never makes an approval token the owner, even beside the owner's session", async () => {
    const { unused, used } = approvalTokens();
    for (const approval of [unused, used]) {
      expect(await routes({ loginOn: true, cookie, approval })).toEqual(ALL_REFUSED);
      expect(await routes({ approval })).toEqual({
        channel: REFUSED,
        events: NEEDS_SESSION,
        fileSaves: SAVES_REFUSED,
        recover: NEEDS_SESSION,
      });
    }
  });

  it("keeps an agent bound to its own token; another agent's token and a revoked one are refused", async () => {
    await useRoomDocument();
    expect(await routes({ agent: tokens.own })).toEqual({
      channel: { status: 200 },
      events: { status: 201 },
      fileSaves: SAVES_REFUSED,
      recover: SAVES_REFUSED,
    });
    expect(await routes({ agent: tokens.other })).toEqual(ALL_REFUSED);
    expect(await routes({ agent: tokens.revoked })).toEqual({
      channel: UNVERIFIED,
      events: BLOCKED,
      fileSaves: SAVES_REFUSED,
      recover: BLOCKED,
    });
  });

  it('answers /invoke with no session and with a revoked token', async () => {
    // `/invoke` is a POST: with an owner and no session the person rule names nobody there
    // (DOR-3330), so the read is refused, where its own GET reads.
    expect(await invokeChannel({})).toEqual(REFUSED);
    expect(await invokeChannel({ agent: tokens.revoked })).toEqual(UNVERIFIED);
  });
});
