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
  user,
  account,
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
import { initAuth, readOwnerAccount, getAuth } from '../../services/core/auth/index.js';
import { endRestartWindowForTests } from '../../services/core/auth/sessions/live-connections.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../services/core/agent-identity/agent-identity-service.js';
import { createServerPrincipal } from '../../services/connectors/principal/server-principal.js';
import { DocChannelMetrics } from '../../services/telemetry/doc-channel-metrics.js';
import { DocChannelService } from '../../services/canvas/doc-channel/service.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../env.js';
import { problemBody } from '@dorkos/http-kit';

vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: {
    status: { enabled: false, connected: false, url: null, port: null, startedAt: null },
  },
}));
const origin = `http://localhost:${env.DORKOS_PORT}`;
let dir: string;
let db: Db;
/** What the composed routes read; each test hands over its own channel and metrics. */
const deps: HonoApiDeps = {};
/** What the diagnostic reads read (`GET /api/debug/doc-channels` is `debug.doc_channel_metrics`). */
let debugReads: { docChannelMetrics: DocChannelMetrics } | undefined;
const fixture = swappableServer();
const server = fixture.server;
let cookies: string[];
let proof: string;
let memberCookies: string[];
let apiKey: string;
let metrics: DocChannelMetrics;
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
// The owner's session and the app's proof: a write needs them once an owner exists (DOR-3330).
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
function urlDocument(slug: string) {
  documentId = rooms.canvas.open(`session:${sessionId}`, 'owner', {
    type: 'url',
    url: `https://example.test/${slug}`,
  }).id;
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
  // One test reads through a cached cookie, which a just-started server skips.
  endRestartWindowForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-metrics-http-'));
  initConfigManager(dir);
  db = createDb(path.join(dir, 'http.db'));
  runMigrations(db);
  initAuth(db, dir);
  configManager.set('auth', { enabled: false });
  const admission = new MainRequestAdmission();
  fixture.mount(
    composedListener(
      admission,
      withCanvasDocReads(deps, undefined, () => debugReads)
    )
  );
  const signup = await request(server)
    .post('/api/auth/sign-up/email')
    .set('Origin', origin)
    .send({ email: 'owner@dork.test', password: 'correct-horse-battery-staple', name: 'Owner' });
  expect(signup.status).toBe(200);
  const login = await request(server)
    .post('/api/person-session')
    .set('Origin', origin)
    .send({ password: 'correct-horse-battery-staple' });
  expect(login.status).toBe(200);
  cookies = login.headers['set-cookie'] as unknown as string[];
  proof = login.body.proof as string;
  const owner = db.select().from(user).get()!;
  const credential = db.select().from(account).get()!;
  const memberId = randomUUID();
  // Seed a future invited member, then use the actual password/session endpoints.
  db.insert(user)
    .values({ ...owner, id: memberId, email: 'member@dork.test', role: 'member' })
    .run();
  db.insert(account)
    .values({ ...credential, id: randomUUID(), accountId: memberId, userId: memberId })
    .run();
  const memberLogin = await request(server)
    .post('/api/auth/sign-in/email')
    .set('Origin', origin)
    .send({ email: 'member@dork.test', password: 'correct-horse-battery-staple' });
  expect(memberLogin.status).toBe(200);
  memberCookies = memberLogin.headers['set-cookie'] as unknown as string[];
  apiKey = (await getAuth()!.api.createApiKey({ body: { userId: owner.id, name: 'metrics-http' } }))
    .key;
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
  metrics = new DocChannelMetrics(db);
  deps.docChannel = { ...http, metrics };
  debugReads = { docChannelMetrics: metrics };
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
  urlDocument(sessionId);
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

const debug = () => request(server).get('/api/debug/doc-channels');
const attempts = () => metrics.readCommittedSnapshot().requestAttempts;
const unavailable = problemBody('temporarily_unavailable', {
  detail: 'Document metrics are not available.',
});
/** A refusal as `<status> <code>`, so one line says both. */
const refusal = async (req: ReturnType<typeof debug>) => {
  const res = await req;
  return `${res.status} ${res.body.code}`;
};

describe('document metrics through the full app', () => {
  // The mount's account-decision bar (`lib/http/account-decision-bar.ts`) decides who reads.
  it('allows the real owner cookie and denies member, API key, agent and approval credentials', async () => {
    configManager.set('auth', { enabled: true });
    expect((await debug()).status).toBe(401);
    expect((await debug().set('Cookie', cookies)).body.window).toBe('retained_current_state');
    expect(await refusal(debug().set('Cookie', memberCookies))).toBe('403 owner_only');
    expect(await refusal(debug().set('Authorization', `Bearer ${apiKey}`))).toBe('403 person_only');
    const owner = () => debug().set('Cookie', cookies);
    expect(await refusal(owner().set('X-DorkOS-Agent', 'forged'))).toBe('403 person_only');
    const identity = initAgentIdentityService(db);
    const token = await identity.mint({ agentPath: project, displayName: 'test' });
    expect(await refusal(owner().set('X-DorkOS-Agent', token))).toBe('403 person_only');
    expect(await refusal(owner().set('X-DorkOS-Approval', 'token'))).toBe('403 person_only');
    expect(await refusal(owner().set('Origin', 'https://attacker.test'))).toBe(
      '403 origin_not_allowed'
    );
  });
  it('keeps login-off local access behind HostGuard and the same person bar', async () => {
    expect((await debug()).status).toBe(200);
    expect((await debug().set('Host', 'attacker.test')).status).toBe(403);
    expect(await refusal(debug().set('X-DorkOS-Agent', 'forged'))).toBe('403 person_only');
    expect(await refusal(debug().set('X-DorkOS-Approval', 'token'))).toBe('403 person_only');
    expect(await refusal(debug().set('Authorization', `Bearer ${apiKey}`))).toBe('403 person_only');
  });
  it('fails closed when the real owner lookup is empty, even with a cached owner cookie', async () => {
    configManager.set('auth', { enabled: true });
    const cached = await request(server).get('/api/auth/get-session').set('Cookie', cookies);
    const cachedCookies = [
      ...cookies,
      ...((cached.headers['set-cookie'] ?? []) as unknown as string[]),
    ];
    db.$client.exec('BEGIN');
    db.delete(user).run();
    try {
      expect(readOwnerAccount()).toBeNull();
      expect(await refusal(debug().set('Cookie', cachedCookies))).toBe('403 owner_only');
    } finally {
      db.$client.exec('ROLLBACK');
    }
  });
  it('returns the same constant 503 for absent instance, native transaction and failed SQL', async () => {
    debugReads = undefined;
    expect((await debug()).body).toEqual(unavailable);
    debugReads = { docChannelMetrics: metrics };
    db.$client.exec('BEGIN');
    try {
      expect((await debug()).body).toEqual(unavailable);
    } finally {
      db.$client.exec('ROLLBACK');
    }
    db.$client.exec('ALTER TABLE canvas_doc_batches RENAME TO temporarily_missing_batches');
    try {
      expect((await debug()).body).toEqual(unavailable);
    } finally {
      db.$client.exec('ALTER TABLE temporarily_missing_batches RENAME TO canvas_doc_batches');
    }
  });
  it('counts actual parser and schema refusals once and leaves early app denials uncounted', async () => {
    expect((await write().set('Content-Type', 'application/json').send('{')).status).toBe(400);
    expect((await post(event({ text: 'x'.repeat(17000) }))).status).toBe(413);
    expect((await post({ ...event(), scope: 'forged' })).status).toBe(400);
    expect((await post(event()).set('Host', 'attacker.test')).status).toBe(403);
    configManager.set('auth', { enabled: true });
    expect((await request(server).post(`${endpoint()}/events`).send(event())).status).toBe(401);
    expect(attempts().rejectedRequestsByClass).toMatchObject({
      invalid: 2,
      too_large: 1,
      authority: 0,
    });
    expect(Object.values(attempts().rejectedRequestsByClass).reduce((a, b) => a + b, 0)).toBe(3);
  });
  it.each([
    {
      label: 'malformed JSON',
      body: '{',
      status: 400,
      problem: problemBody('malformed_request', {
        detail: 'The document event is not valid JSON.',
      }),
      reason: 'invalid',
      variant: 'EVENTS',
    },
    {
      label: 'oversized JSON',
      body: JSON.stringify({ text: 'x'.repeat(17000) }),
      status: 413,
      problem: problemBody('request_too_large', {
        detail: 'The document event is too large. Send a smaller one.',
      }),
      reason: 'too_large',
      variant: 'EvEnTs',
    },
  ] as const)('counts parser refusals for $label case variants', async (scenario) => {
    localDocument();
    configManager.set('auth', { enabled: true });
    for (const suffix of ['events', scenario.variant]) {
      const response = await request(server)
        .post(`${endpoint()}/${suffix}`)
        .set('Cookie', cookies)
        .set('Content-Type', 'application/json')
        .send(scenario.body);
      expect(response.status).toBe(scenario.status);
      expect(response.headers['content-type']).toContain('application/problem+json');
      expect(response.body).toEqual(scenario.problem);
    }
    expect(attempts().rejectedRequestsByClass[scenario.reason]).toBe(2);
    // Valid JSON reaches schema validation on the route itself. Routes match
    // case-sensitively on the Hono chain (`http/api-chain.ts`), so the uppercase
    // spelling the body limit still applied to is the `/api` 404, and counts
    // nothing.
    const valid = await write().send({});
    expect(valid.status).toBe(400);
    expect(valid.body).toMatchObject({ code: 'invalid_request' });
    const uppercase = await request(server)
      .post(`${endpoint()}/EVENTS`)
      .set('Cookie', cookies)
      .send({});
    expect(uppercase.status).toBe(404);
    expect(uppercase.body).toEqual(
      problemBody('not_found', { detail: 'This server has no API route at that path.' })
    );
    expect(attempts().rejectedRequestsByClass.invalid).toBe(scenario.reason === 'invalid' ? 3 : 1);
    expect((await debug().set('Cookie', cookies)).body.requestAttempts).toEqual(attempts());
  });
  it('preserves real duplicate, rate Retry-After, manifest, conflict, storage and authority outcomes', async () => {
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
    grant({ eventsPerMinute: 1 });
    const input = event();
    expect((await post(input)).status).toBe(201);
    expect((await post(input)).status).toBe(200);
    expect((await post({ ...input, payload: { done: false } })).status).toBe(409);
    const limited = await post(event());
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect((await post(event({ wrong: true }))).status).toBe(422);
    urlDocument('storage');
    db.$client.exec(
      "CREATE TRIGGER fail_metrics_input BEFORE INSERT ON canvas_doc_events BEGIN SELECT RAISE(ABORT,'forced'); END;"
    );
    const failed = event();
    try {
      expect((await post(failed)).status).toBe(507);
      expect(http.channels.getEvent(documentId, failed.id)).toBeUndefined();
    } finally {
      db.$client.exec('DROP TRIGGER fail_metrics_input');
    }
    documentId = 'missing';
    expect((await post(event())).status).toBe(404);
    expect(attempts().rejectedRequestsByClass).toMatchObject({
      conflict: 1,
      rate_backlog: 1,
      manifest: 1,
      storage: 1,
      authority: 1,
    });
    expect(Object.values(attempts().rejectedRequestsByClass).reduce((a, b) => a + b, 0)).toBe(5);
  });
  it('records closed-channel refusal and an actual uncomposed acceptance engine as separate classes', async () => {
    db.update(canvasDocChannels)
      .set({ closedAt: new Date().toISOString() })
      .where(eq(canvasDocChannels.documentId, documentId))
      .run();
    expect((await post(event())).status).toBe(404);
    urlDocument('not-composed');
    deps.docChannel = {
      ...http,
      metrics,
      service: new DocChannelService(rooms.canvasDocuments, http.channels, http.authorization),
    };
    const unavailable = await post(event());
    expect(unavailable.status).toBe(503);
    expect(unavailable.body).toMatchObject({
      code: 'temporarily_unavailable',
    });
    expect(attempts().rejectedRequestsByClass).toMatchObject({ authority: 1, unavailable: 1 });
  });
  it('counts only actual retention reset responses, including repeated reset attempts', async () => {
    const input = event();
    expect((await post(input)).status).toBe(201);
    const cold = await request(server).get(`${endpoint()}/channel?since=0`);
    expect(cold.body).toMatchObject({ retentionFloor: 1, resetRequired: false });
    expect(attempts().replayRetentionResetResponses).toBe(0);
    db.update(canvasDocEvents)
      .set({ payload: sql`'null'`, payloadPrunedAt: new Date().toISOString() })
      .where(eq(canvasDocEvents.eventId, input.id))
      .run();
    db.update(canvasDocChannels)
      .set({ retentionFloor: 2 })
      .where(eq(canvasDocChannels.documentId, documentId))
      .run();
    for (let i = 0; i < 2; i++)
      expect((await request(server).get(`${endpoint()}/channel?since=0`)).body.resetRequired).toBe(
        true
      );
    expect((await request(server).get(`${endpoint()}/channel?since=1`)).body.resetRequired).toBe(
      false
    );
    expect((await request(server).get(`${endpoint()}/events/${input.id}`)).status).toBe(200);
    expect(attempts().replayRetentionResetResponses).toBe(2);
  });
  it('cannot retry, alter responses or log when the observer throws after finish', async () => {
    localDocument();
    configure();
    grant({ eventsPerMinute: 1 });
    const log = vi.spyOn(logger, 'error');
    const observer = vi.spyOn(metrics, 'recordHttpResult').mockImplementation(() => {
      throw new Error('private observer detail');
    });
    const input = event();
    const first = await post(input);
    const duplicate = await post(input);
    expect(first.status).toBe(201);
    expect(duplicate.status).toBe(200);
    expect(first.body.receipt.docSeq).toBe(1);
    expect(duplicate.body.receipt.docSeq).toBe(1);
    expect((await request(server).get(`${endpoint()}/channel`)).body.events).toEqual([
      expect.objectContaining({
        docSeq: 1,
        event: expect.objectContaining({
          id: input.id,
          type: input.type,
          direction: 'upstream',
          payload: input.payload,
        }),
      }),
      expect.objectContaining({
        docSeq: 2,
        event: expect.objectContaining({
          type: 'event.status',
          direction: 'system',
          payload: {
            eventId: input.id,
            routeId: 'tasks',
            status: 'pending',
            batchId: first.body.deliveries[0].batchId,
          },
        }),
      }),
    ]);
    expect((await post({ ...input, payload: { different: true } })).status).toBe(409);
    expect((await write().set('Content-Type', 'application/json').send('{')).status).toBe(400);
    const limited = await post(event());
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect(observer).toHaveBeenCalledTimes(6);
    expect(log).not.toHaveBeenCalled();
  });
});
