/** @vitest-environment node */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import {
  createDb,
  runMigrations,
  agents,
  sessionMetadata,
  canvasDocChannels,
  canvasDocEvents,
  canvasDocBatches,
  agentIdentityTokens,
  sql,
  eq,
  type Db,
} from '@dorkos/db';
import { composedListener, withCanvasDocReads } from '../../http/__tests__/composed-listener.js';
import type { HonoApiDeps } from '../../http/hono-api.js';
import {
  createRoomSubsystem,
  setRoomService,
  type RoomSubsystem,
} from '../../services/rooms/index.js';
import { RoomRepoStore } from '../../services/rooms/repo/room-repo-store.js';
import { composeDocChannelHttp } from '../../services/canvas/doc-channel/__tests__/doc-channel-http.js';
import { ApprovalService } from '../../services/core/approvals/approval-service.js';
import { initAuth, readOwnerAccount } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../services/core/agent-identity/agent-identity-service.js';
import { createServerPrincipal } from '../../services/connectors/principal/server-principal.js';
import { env } from '../../env.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';

vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: {
    status: { enabled: false, connected: false, url: null, port: null, startedAt: null },
  },
}));
const origin = `http://localhost:${env.DORKOS_PORT}`;
let dir: string;
let db: Db;
/** What the composed routes read; each test hands over its own document channel. */
const deps: HonoApiDeps = {};
const fixture = swappableServer();
const server = fixture.server;
let cookies: string[];
let proof: string;
let rooms: RoomSubsystem;
let http: ReturnType<typeof composeDocChannelHttp>;
let approvals: ApprovalService;
let sessionId: string;
let agentId: string;
let project: string;
let documentId: string;
const event = (payload: unknown = { done: true }) => ({
  v: 1 as const,
  id: randomUUID(),
  type: 'task.changed',
  payload,
});
const endpoint = () => `/api/canvas/docs/${documentId}`;
// The owner's session: a write needs it once an owner exists (DOR-3330), as in rooms.
const write = () =>
  request(server).post(`${endpoint()}/events`).set('Cookie', cookies).set('X-DorkOS-Person', proof);
const post = (body: object) => write().send(body);
function operator() {
  return {
    surface: 'http' as const,
    principal: createServerPrincipal({
      kind: 'operator',
      owner: { kind: 'user', userId: readOwnerAccount()!.id },
    }),
  };
}
function localDocument() {
  documentId = rooms.canvas.open(`session:${sessionId}`, 'owner', {
    type: 'file',
    sourcePath: path.join(project, 'tasks.md'),
  }).id;
}
function manifest(types: Record<string, unknown>, limits?: Record<string, number>) {
  fs.mkdirSync(path.join(project, '.dork'), { recursive: true });
  fs.writeFileSync(
    path.join(project, '.dork/app.json'),
    JSON.stringify({ v: 1, types, ...(limits ? { limits } : {}) })
  );
}
function configure() {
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
    operator(),
    agentId
  );
}
function grant(limits?: { envelopeBytes?: number; eventsPerMinute?: number }) {
  const input = {
    documentId,
    routeId: 'tasks',
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    limits,
  };
  const pending = http.grants.grant(input, operator());
  if (pending.kind !== 'approval_required') throw new Error('Expected approval');
  approvals.grant(pending.ticket.approvalId);
  const granted = http.grants.grant(input, operator(), pending.ticket.token);
  if (granted.kind !== 'granted') throw new Error('Expected grant');
  return granted.grant;
}
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-http-'));
  initConfigManager(dir);
  db = createDb(path.join(dir, 'http.db'));
  runMigrations(db);
  initAuth(db, dir);
  configManager.set('auth', { enabled: false });
  const admission = new MainRequestAdmission();
  fixture.mount(composedListener(admission, withCanvasDocReads(deps, db)));
  const signup = await request(server)
    .post('/api/auth/sign-up/email')
    .set('Origin', origin)
    .send({ email: 'owner@dork.test', password: 'correct-horse-battery-staple', name: 'Owner' });
  expect(signup.status).toBe(200);
  // The owner's one step-up at this computer: its session and the app's proof (DOR-3330).
  const login = await request(server)
    .post('/api/person-session')
    .set('Origin', origin)
    .send({ password: 'correct-horse-battery-staple' });
  expect(login.status).toBe(200);
  cookies = login.headers['set-cookie'] as unknown as string[];
  proof = login.body.proof as string;
});
beforeEach(() => {
  configManager.set('auth', { enabled: false });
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
  project = fs.mkdtempSync(path.join(dir, 'source-'));
  fs.writeFileSync(path.join(project, 'tasks.md'), 'Tasks');
  sessionId = randomUUID();
  agentId = randomUUID();
  const now = new Date().toISOString();
  db.insert(agents)
    .values({
      id: agentId,
      name: 'test',
      runtime: 'claude-code',
      projectPath: project,
      registeredAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(sessionMetadata)
    .values({ sessionId, runtime: 'claude-code', agentPath: project, createdAt: now })
    .run();
  documentId = rooms.canvas.open(`session:${sessionId}`, 'owner', {
    type: 'url',
    url: `https://example.test/${sessionId}`,
  }).id;
});
afterEach(() => {
  configManager.set('auth', { enabled: false });
  resetAgentIdentityService();
  vi.restoreAllMocks();
});
afterAll(() => {
  db.$client.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('mounted document HTTP endpoints', () => {
  it('records, duplicates and inspects the same retained receipt without launching a runtime', async () => {
    const input = event();
    const first = await post(input);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      receipt: { id: input.id, status: 'recorded', docSeq: 1 },
      deliveries: [],
    });
    const duplicate = await post(input);
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.receipt).toMatchObject({ id: input.id, status: 'duplicate', docSeq: 1 });
    const receipt = await request(server).get(`${endpoint()}/events/${input.id}`);
    expect(receipt.status).toBe(200);
    expect(receipt.body).toMatchObject({
      receipt: { status: 'recorded', docSeq: 1 },
      payloadAvailable: true,
    });
    expect(JSON.stringify(receipt.body)).not.toMatch(
      /provenance|approvalEvidence|acknowledgedBy|projectPath/
    );
  });
  it('returns ordered bounded pages and state without a cold-cursor reset', async () => {
    await post(event());
    await post(event());
    const page = await request(server).get(`${endpoint()}/channel?since=0&limit=1`);
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({
      highWatermark: 2,
      retentionFloor: 1,
      receiptRetentionFloor: 1,
      resetRequired: false,
      state: {},
      stateRev: 0,
    });
    expect(page.body.events).toHaveLength(1);
    const next = await request(server).get(`${endpoint()}/channel?since=1&limit=1`);
    expect(next.body.events[0].docSeq).toBe(2);
  });
  it.each([
    'limit=0',
    'limit=201',
    'limit=1x',
    'limit=1&limit=2',
    'since=-1',
    'since=9007199254740992',
    'unknown=1',
  ])('rejects malformed paging %s', async (query) => {
    expect((await request(server).get(`${endpoint()}/channel?${query}`)).status).toBe(400);
  });
  it('rejects empty/malformed JSON, reserved types and forged authority fields', async () => {
    expect((await write()).status).toBe(400);
    expect((await write().set('Content-Type', 'application/json').send('{')).status).toBe(400);
    expect((await post({ ...event(), type: 'doc.edited' })).status).toBe(400);
    for (const key of [
      'routes',
      'sender',
      'cwd',
      'forAgent',
      'permissions',
      'replyContext',
      'scope',
      'documentId',
    ])
      expect((await post({ ...event(), [key]: 'forged' })).status).toBe(400);
  });
  it('returns 409 for conflicting accepted identity and 413 for oversized data', async () => {
    const input = event();
    expect((await post(input)).status).toBe(201);
    const conflict = await post({ ...input, payload: { different: true } });
    expect(conflict.status).toBe(409);
    expect(conflict.headers['content-type']).toContain('application/problem+json');
    expect(conflict.body).toMatchObject({
      code: 'conflict',
      detail: 'The document changed. Refresh it before trying again.',
    });
    const tooLarge = await post(event({ text: 'x'.repeat(17000) }));
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.headers['content-type']).toContain('application/problem+json');
    expect(tooLarge.body).toMatchObject({ code: 'request_too_large' });
    expect(tooLarge.body).not.toHaveProperty('reason');
  });
  it('keeps accepted retries before rate accounting and returns Retry-After for new input', async () => {
    localDocument();
    configure();
    grant({ eventsPerMinute: 1 });
    const input = event();
    expect((await post(input)).status).toBe(201);
    const limited = await post(event());
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect(limited.body).toMatchObject({ code: 'rate_limited', retryAfterMs: 60_000 });
    expect((await post(input)).status).toBe(200);
  });
  it('accepts and retains new input while a destination batch is already running', async () => {
    localDocument();
    configure();
    grant();
    const initial = await post(event());
    expect(initial.status).toBe(201);
    const batchId = initial.body.deliveries[0].batchId as string;
    db.update(canvasDocBatches)
      .set({ status: 'turn_started' })
      .where(eq(canvasDocBatches.batchId, batchId))
      .run();
    const input = event();
    const accepted = await post(input);
    expect(accepted.status).toBe(201);
    expect(accepted.body.receipt.status).toBe('recorded');
    expect((await request(server).get(`${endpoint()}/events/${input.id}`)).status).toBe(200);
    expect(accepted.body.deliveries[0].status).toBe('pending');
    expect(accepted.body.deliveries[0].batchId).not.toBe(batchId);
  });
  it('rechecks a verified room agent token after asynchronous access and before recording', async () => {
    const owner = rooms.authors.bindOwner(readOwnerAccount()!.id).id;
    const room = rooms.service.createRoom(
      { kind: 'channel', title: 'Shared', members: [], agentPaths: [project] },
      viewerOf(rooms.service, owner)
    );
    documentId = rooms.canvas.open(`room:${room.id}`, owner, {
      type: 'url',
      url: 'https://example.test/shared',
    }).id;
    const identity = initAgentIdentityService(db);
    const token = await identity.mint({ agentPath: project, displayName: 'test' });
    expect(
      (await request(server).get(`${endpoint()}/channel`).set('X-DorkOS-Agent', token)).status
    ).toBe(200);
    const original = http.authorization.require.bind(http.authorization);
    vi.spyOn(http.authorization, 'require').mockImplementation(async (...args) => {
      const result = await original(...args);
      db.update(agentIdentityTokens)
        .set({ revokedAt: new Date().toISOString() })
        .where(eq(agentIdentityTokens.agentPath, project))
        .run();
      return result;
    });
    const input = event();
    expect(
      (await request(server).post(`${endpoint()}/events`).set('X-DorkOS-Agent', token).send(input))
        .status
    ).toBe(404);
    expect(http.channels.getEvent(documentId, input.id)).toBeUndefined();
  });
  it('honors the exact granted envelope ceiling', async () => {
    localDocument();
    configure();
    grant({ envelopeBytes: 256 });
    expect((await post(event({ text: 'x'.repeat(500) }))).status).toBe(413);
    expect(http.channels.getChannel(documentId)?.nextDocSeq).toBe(1);
  });
  it('rolls back a SQLite failure and returns 507 without a partial event', async () => {
    db.$client.exec(
      "CREATE TRIGGER fail_doc_input BEFORE INSERT ON canvas_doc_events BEGIN SELECT RAISE(ABORT,'forced'); END;"
    );
    const input = event();
    try {
      expect((await post(input)).status).toBe(507);
      expect(http.channels.getEvent(documentId, input.id)).toBeUndefined();
      expect(http.channels.getChannel(documentId)?.nextDocSeq).toBe(1);
    } finally {
      db.$client.exec('DROP TRIGGER fail_doc_input');
    }
  });
  it('validates current manifests for new input while preserving accepted retry receipts after edits', async () => {
    localDocument();
    manifest({
      'task.changed': {
        type: 'object',
        required: ['done'],
        properties: { done: { type: 'boolean' } },
        additionalProperties: false,
      },
    });
    configure();
    const granted = grant();
    const input = event();
    expect((await post(input)).status).toBe(201);
    expect((await post(event({ wrong: true }))).status).toBe(422);
    fs.writeFileSync(path.join(project, '.dork/app.json'), '{');
    expect((await post(input)).status).toBe(200);
    expect(http.channels.getGrant(granted.grantId)?.revokedAt).not.toBeNull();
    expect((await post(event())).status).toBe(422);
  });
  it('applies the canonical app root manifest to a nested document', async () => {
    fs.mkdirSync(path.join(project, 'nested'));
    const sourcePath = path.join(project, 'nested/tasks.md');
    fs.writeFileSync(sourcePath, 'Tasks');
    documentId = rooms.canvas.open(`session:${sessionId}`, 'owner', {
      type: 'file',
      sourcePath,
    }).id;
    manifest({ 'task.changed': { type: 'object', required: ['done'] } });
    expect((await post(event({ wrong: true }))).status).toBe(422);
    expect(http.channels.getChannel(documentId)?.nextDocSeq).toBe(1);
  });
  it('refuses local-source authority when its server mapping is missing or escapes', async () => {
    const missing = rooms.canvas.open(`session:${randomUUID()}`, 'owner', {
      type: 'file',
      sourcePath: path.join(project, 'tasks.md'),
    });
    documentId = missing.id;
    expect((await post(event())).status).toBe(403);
    localDocument();
    const outside = path.join(dir, 'outside.md');
    fs.writeFileSync(outside, 'outside');
    fs.unlinkSync(path.join(project, 'tasks.md'));
    fs.symlinkSync(outside, path.join(project, 'tasks.md'));
    expect((await post(event())).status).toBe(403);
  });
  it('reports unavailable during startup without silently accepting input', async () => {
    delete deps.docChannel;
    expect((await post(event())).status).toBe(503);
  });
  it('keeps login-on reads and writes behind the actual session gate', async () => {
    configManager.set('auth', { enabled: true });
    expect((await request(server).post(`${endpoint()}/events`).send(event())).status).toBe(401);
    const input = event();
    expect(
      (await request(server).post(`${endpoint()}/events`).set('Cookie', cookies).send(input)).status
    ).toBe(201);
    expect((await request(server).get(`${endpoint()}/events/${input.id}`)).status).toBe(401);
    expect((await request(server).get(`${endpoint()}/channel`).set('Cookie', cookies)).status).toBe(
      200
    );
  });
  it('preserves host/origin guards on the mounted mutation', async () => {
    expect(
      (
        await request(server)
          .post(`${endpoint()}/events`)
          .set('Host', 'attacker.test')
          .send(event())
      ).status
    ).toBe(403);
    expect(
      (
        await request(server)
          .post(`${endpoint()}/events`)
          .set('Origin', 'https://attacker.test')
          .send(event())
      ).status
    ).toBeGreaterThanOrEqual(400);
  });
  it('refuses unknown agent headers and keeps session documents private from verified agents', async () => {
    expect(
      (await request(server).get(`${endpoint()}/channel`).set('X-DorkOS-Agent', 'unverified'))
        .status
    ).toBe(401);
    const identity = initAgentIdentityService(db);
    const token = await identity.mint({ agentPath: project, displayName: 'test' });
    expect(
      (await request(server).get(`${endpoint()}/channel`).set('X-DorkOS-Agent', token)).status
    ).toBe(404);
  });
  it('checks current room membership before events, replay and receipts', async () => {
    const owner = rooms.authors.bindOwner(readOwnerAccount()!.id).id;
    const room = rooms.service.createRoom(
      { kind: 'channel', title: 'Private', members: [], agentPaths: [] },
      viewerOf(rooms.service, owner)
    );
    documentId = rooms.canvas.open(`room:${room.id}`, owner, {
      type: 'url',
      url: 'https://example.test/room',
    }).id;
    const input = event();
    expect((await post(input)).status).toBe(201);
    const identity = initAgentIdentityService(db);
    const token = await identity.mint({ agentPath: project, displayName: 'test' });
    for (const suffix of ['/channel', `/events/${input.id}`])
      expect(
        (await request(server).get(`${endpoint()}${suffix}`).set('X-DorkOS-Agent', token)).status
      ).toBe(404);
    expect(
      (
        await request(server)
          .post(`${endpoint()}/events`)
          .set('X-DorkOS-Agent', token)
          .send(event())
      ).status
    ).toBe(404);
    documentId = 'missing';
    expect((await request(server).get(`${endpoint()}/channel`)).status).toBe(404);
  });
  it('exposes payload/reset and receipt floors without fabricating removed history', async () => {
    const input = event();
    await post(input);
    db.update(canvasDocEvents)
      .set({ payload: sql`'null'`, payloadPrunedAt: new Date().toISOString() })
      .where(eq(canvasDocEvents.eventId, input.id))
      .run();
    db.update(canvasDocChannels)
      .set({ retentionFloor: 2 })
      .where(eq(canvasDocChannels.documentId, documentId))
      .run();
    const page = await request(server).get(`${endpoint()}/channel?since=0`);
    expect(page.body).toMatchObject({
      resetRequired: true,
      retentionFloor: 2,
      receiptRetentionFloor: 1,
      events: [],
    });
    expect(page.body.receipts[0].payloadAvailable).toBe(false);
  });
});
