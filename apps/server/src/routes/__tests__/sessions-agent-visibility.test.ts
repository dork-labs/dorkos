import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
/**
 * Who may read a session over HTTP (spec `audit-trail` §3.4, PR4 leak fixes).
 *
 * An agent caller (anything presenting `X-DorkOS-Agent`) reads agent work
 * sessions and never a person's own chat; a private session reads as 404, not
 * 403, so its existence is not confirmed. The owner (no agent header) reads
 * everything, exactly as before.
 */
import http from 'node:http';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';

vi.mock('../../lib/boundary.js', () => ({
  // The protected-folder rule finds the home folder through this (DOR-4060).
  expandTilde: (p: string) => (p === '~' ? (process.env.HOME ?? '/') : p),
  validateBoundary: vi.fn(async (p: string) => p),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
  getBoundary: vi.fn(() => '/mock/home'),
  initBoundary: vi.fn().mockResolvedValue('/mock/home'),
  isWithinBoundary: vi.fn().mockResolvedValue(true),
  BoundaryError: class BoundaryError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'BoundaryError';
      this.code = code;
    }
  },
}));

let fakeRuntime: FakeAgentRuntime;

vi.mock('../../services/core/runtime-registry.js', () => ({
  runtimeRegistry: {
    computerRuntimeForAgentPath: () => undefined,
    getNativeSessionCwd: vi.fn(() => null),
    getDefault: vi.fn(() => fakeRuntime),
    get: vi.fn(() => fakeRuntime),
    listRuntimes: vi.fn(() => [fakeRuntime]),
    getAllCapabilities: vi.fn(() => ({})),
    getDefaultType: vi.fn(() => 'fake'),
    resolveForSession: vi.fn(async () => fakeRuntime),
    resolveForSessionWithOwnership: vi.fn(async () => ({ runtime: fakeRuntime, bound: true })),
    getSessionRuntimeType: vi.fn(async () => 'fake'),
    persistSessionRuntime: vi.fn(async () => {}),
    has: vi.fn(() => true),
    getSessionSettings: vi.fn(async () => null),
    saveSessionSettings: vi.fn(async () => {}),
    getSessionSettingsMany: vi.fn(() => new Map()),
    getSessionAgentPath: vi.fn(async () => null),
    resolveSessionRuntime: vi.fn(async () => ({ type: 'fake', bound: true })),
  },
  RuntimeNotRegisteredError: class RuntimeNotRegisteredError extends Error {},
}));

vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: {
    status: { enabled: false, connected: false, url: null, port: null, startedAt: null },
  },
}));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));

vi.mock('@dorkos/shared/manifest', () => ({ readManifest: vi.fn(async () => null) }));

import { Hono } from 'hono';
import request from '@dorkos/test-utils/supertest';
import { createTestDb } from '@dorkos/test-utils/db';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import type { ApiEnv } from '../../http/api-chain.js';
import { createSessionRoutes } from '../sessions.js';
import { composedListener } from '../../http/__tests__/composed-listener.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import {
  getOrCreateProjector,
  disposeProjector,
} from '../../services/session/session-state-projector.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../services/session/message-queue-store.js';
import { resetMessageDispatcher } from '../../services/session/message-dispatcher.js';
import { recordDispatchStart } from '../../services/telemetry/dispatch-buffers.js';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { diffDomain } from '../../services/core/self-description/dorkos-registry.js';
import { computerReadsDomains } from '../../services/core/runtime-doors/computer-read-capabilities.js';
import {
  COMPUTER_READS_PORTS,
  wireComputerReaders,
} from '../../http/__tests__/computer-reads-registry.js';
import { sessionReadsDomain } from '../../services/core/self-description/dorkos-registry.js';
import { turnControlDomain } from '../../services/core/runtime-doors/turn-control-capabilities.js';
import { chatWindowDomain } from '../../services/core/runtime-doors/chat-window-capabilities.js';
import { continueOptionsDomain } from '../../services/core/runtime-doors/continue-options-capability.js';
import { continueOptionsDeps } from '../../startup/steps/capability-wiring/route-door-deps.js';
import { registerClaudeCodeFacts } from '../../startup/register-claude-code-facts.js';

// What the server's startup registers (DOR-4928): unregistered, the protected-path policy
// refuses every path and turn code knows no Claude transcript.
registerClaudeCodeFacts();

const admission = new MainRequestAdmission();
// The debug reads are capabilities the mount serves, read through boot's readers (DOR-4978).
wireComputerReaders();
/** The session routes' deps; the `/recent` test lends them an agent folder. */
const sessionDeps: { meshCore?: never } = {};
// Routed as the running server routes: the diff routes answer from Hono, and
// all but the raw bytes are capabilities the mount serves, as are the chat reads.
const server = listeningServer(
  composedListener(admission, {
    capabilities: composeRegistry(
      [
        diffDomain,
        sessionReadsDomain,
        turnControlDomain,
        chatWindowDomain,
        continueOptionsDomain,
        ...computerReadsDomains,
      ],
      { logger: noopLogger, continueOptionsDeps }
    ),
    capabilityPorts: COMPUTER_READS_PORTS,
    sessions: sessionDeps,
  })
);

/** A person's own chat in the app. */
const PRIVATE = '00000000-0000-4000-8000-0000000000a1';
/** A scheduled run: agent work. */
const WORK = '00000000-0000-4000-8000-0000000000b2';
const AGENT = { 'X-DorkOS-Agent': 'agent-token' };

function sessionRow(id: string) {
  return {
    id,
    title: id === PRIVATE ? 'My own chat' : 'Nightly run',
    createdAt: '2026-10-01',
    updatedAt: '2026-10-01',
    permissionMode: 'default' as const,
    runtime: 'fake',
  };
}

/** Open the SSE stream and answer its status code, then hang up. */
function eventsStatus(sessionId: string, headers: Record<string, string>): Promise<number> {
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: `/api/sessions/${sessionId}/events`, headers },
      (res) => {
        resolve(res.statusCode ?? 0);
        res.destroy();
        req.destroy();
      }
    );
    req.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
    });
  });
}

beforeEach(() => {
  setMessageQueueStore(new MessageQueueStore(createTestDb()));
  fakeRuntime = new FakeAgentRuntime();
  vi.clearAllMocks();
  fakeRuntime.getSessionETag.mockResolvedValue(null);
  fakeRuntime.getInternalSessionId.mockReturnValue(undefined);
  fakeRuntime.getSessionCwd = vi.fn(() => '/mock/home/project');
  fakeRuntime.hasSession.mockReturnValue(true);
  fakeRuntime.getSession.mockImplementation(async (_cwd, id) => sessionRow(id));
  fakeRuntime.listSessions.mockResolvedValue([sessionRow(PRIVATE), sessionRow(WORK)]);
  fakeRuntime.getMessageHistory.mockResolvedValue([
    { id: 'm1', role: 'user', content: 'thinking aloud' },
  ]);
  fakeRuntime.getSessionTasks.mockResolvedValue([]);
  fakeRuntime.getSessionSnapshot.mockImplementation((_ctx, sessionId) =>
    getOrCreateProjector(sessionId).buildSnapshot(async () => [])
  );
  fakeRuntime.subscribeSession = vi.fn((_ctx, sessionId, sinceCursor, signal) =>
    getOrCreateProjector(sessionId).subscribe(sinceCursor, signal)
  );
  initSessionVisibility(
    (ids) => new Map(ids.map((id) => [id, id === WORK ? 'space' : 'participants'] as const))
  );
});

afterEach(() => {
  delete sessionDeps.meshCore;
  resetSessionVisibility();
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  disposeProjector(PRIVATE);
  disposeProjector(WORK);
});

const reads = [
  ['GET /:id', (id: string) => `/api/sessions/${id}`],
  ['GET /:id/messages', (id: string) => `/api/sessions/${id}/messages`],
  ['GET /:id/tasks', (id: string) => `/api/sessions/${id}/tasks`],
] as const;

describe('an agent reading sessions', () => {
  it.each(reads)("%s on a person's own chat is 404, and never read", async (_name, path) => {
    const res = await request(server).get(path(PRIVATE)).set(AGENT);

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('session_not_found');
    expect(fakeRuntime.getMessageHistory).not.toHaveBeenCalled();
    expect(fakeRuntime.getSessionTasks).not.toHaveBeenCalled();
  });

  it.each(reads)('%s on agent work is readable', async (_name, path) => {
    const res = await request(server).get(path(WORK)).set(AGENT);

    expect(res.status).toBe(200);
  });

  it("GET /:id/events on a person's own chat is 404; on agent work it streams", async () => {
    expect(await eventsStatus(PRIVATE, AGENT)).toBe(404);
    expect(fakeRuntime.getSessionSnapshot).not.toHaveBeenCalled();
    expect(await eventsStatus(WORK, AGENT)).toBe(200);
  });

  it("GET / and GET /recent leave out a person's own chats", async () => {
    const list = await request(server).get('/api/sessions').set(AGENT);
    expect(list.status).toBe(200);
    expect(list.body.sessions.map((s: { id: string }) => s.id)).toEqual([WORK]);

    const recent = await request(server).get('/api/sessions/recent').set(AGENT);
    expect(recent.status).toBe(200);
    expect(recent.body.sessions.map((s: { id: string }) => s.id)).not.toContain(PRIVATE);
  });

  it("GET / fills an agent's page past a person's chat, and its cursor works for nobody else", async () => {
    // Newest first, the private chat first: filtered before the cut, the page still holds one.
    const newer = { ...sessionRow(PRIVATE), updatedAt: '2026-10-02' };
    fakeRuntime.listSessions.mockResolvedValue([newer, sessionRow(WORK)]);
    const page = await request(server).get('/api/sessions?limit=1').set(AGENT);
    expect(page.body.sessions.map((s: { id: string }) => s.id)).toEqual([WORK]);
    const owners = await request(server).get('/api/sessions?limit=1');
    expect(owners.body.sessions.map((s: { id: string }) => s.id)).toEqual([PRIVATE]);
    const cursor = encodeURIComponent(owners.body.nextCursor);
    expect((await request(server).get(`/api/sessions?cursor=${cursor}`)).status).toBe(200);
    expect((await request(server).get(`/api/sessions?cursor=${cursor}`).set(AGENT)).status).toBe(
      400
    );
  });

  it("GET /recent fills an agent's page past a person's chat", async () => {
    // One agent in the project folder, so `/recent` has a folder to list.
    sessionDeps.meshCore = {
      listWithPaths: () => [{ projectPath: '/mock/home/project' }],
    } as never;
    const newer = { ...sessionRow(PRIVATE), updatedAt: '2026-10-02', cwd: '/mock/home/project' };
    fakeRuntime.listSessions.mockResolvedValue([
      newer,
      { ...sessionRow(WORK), cwd: '/mock/home/project' },
    ]);
    const recent = (headers = {}) =>
      request(server).get('/api/sessions/recent?limit=1').set(headers);
    expect((await recent(AGENT)).body.sessions.map((s: { id: string }) => s.id)).toEqual([WORK]);
    expect((await recent()).body.sessions.map((s: { id: string }) => s.id)).toEqual([PRIVATE]);
  });

  it('GET /api/debug/sessions/:id applies the same check', async () => {
    expect((await request(server).get(`/api/debug/sessions/${PRIVATE}`).set(AGENT)).status).toBe(
      404
    );
    expect((await request(server).get(`/api/debug/sessions/${WORK}`).set(AGENT)).status).toBe(200);
  });
});

describe('debug lists an agent reads', () => {
  it("leave out a person's own chat; the owner sees both", async () => {
    recordDispatchStart({ dispatchId: 'd-private', origin: 'session', sessionId: PRIVATE });
    recordDispatchStart({ dispatchId: 'd-work', origin: 'session', sessionId: WORK });
    getOrCreateProjector(PRIVATE);
    getOrCreateProjector(WORK);
    const ids = (rows: { sessionId?: string }[]) => rows.map((row) => row.sessionId);

    const dispatches = await request(server).get('/api/debug/dispatches').set(AGENT);
    expect(ids(dispatches.body.recent)).toContain(WORK);
    expect(ids(dispatches.body.recent)).not.toContain(PRIVATE);
    const projectors = await request(server).get('/api/debug/projectors').set(AGENT);
    expect(ids(projectors.body.projectors)).toContain(WORK);
    expect(ids(projectors.body.projectors)).not.toContain(PRIVATE);

    const owner = await request(server).get('/api/debug/projectors');
    expect(ids(owner.body.projectors)).toEqual(expect.arrayContaining([PRIVATE, WORK]));
  });
});

/** The diff routes, each naming its session in the query or body. */
const diffRoutes = [
  ['get', '/baseline', { path: 'a.ts' }],
  ['get', '/pending', {}],
  ['get', '/baseline/raw', { path: 'a.png' }],
  ['post', '/revert', { path: 'a.ts' }],
] as const;

describe('the diff routes', () => {
  const call = (verb: 'get' | 'post', tail: string, extra: object, sessionId: string) => {
    const params = { cwd: '/mock/home/project', sessionId, ...extra };
    const req = request(server)[verb](`/api/diff${tail}`).set(AGENT);
    return verb === 'get' ? req.query(params) : req.send(params);
  };

  it.each(diffRoutes)(
    "%s %s on a person's own chat is 404 to an agent",
    async (verb, tail, extra) => {
      const res = await call(verb, tail, extra, PRIVATE);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('session_not_found');
    }
  );

  it.each(diffRoutes)('%s %s on agent work passes the check', async (verb, tail, extra) => {
    const res = await call(verb, tail, extra, WORK);
    expect(res.body.code).not.toBe('session_not_found');
  });

  // Marking a file reviewed is a person's mark on any chat, so an agent is
  // refused before the chat is even looked up.
  it.each([PRIVATE, WORK])(
    'post /baseline/advance on %s is person-only to an agent',
    async (id) => {
      const res = await call('post', '/baseline/advance', { path: 'a.ts' }, id);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
    }
  );
});

/** Every other `/:id` route, reached by the router-level guard. */
const everyRoute = [
  ['get', '/chat-messages'],
  ['get', '/settings'],
  ['get', '/runtime-type'],
  ['get', '/limit-history'],
  ['get', '/canvas'],
  ['post', '/fork'],
  ['post', '/messages'],
  ['patch', ''],
  ['patch', '/queue/m1'],
] as const;

describe('the guard in front of every session route', () => {
  it.each(everyRoute)("%s /:id%s on a person's own chat is 404 to an agent", async (verb, tail) => {
    const res = await request(server)
      [verb](`/api/sessions/${PRIVATE}${tail}`)
      .set(AGENT)
      .send({ content: 'hello' });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('session_not_found');
  });

  // A chat's settings and its open fold the guard in too: before the mode bar, the
  // body check and any write, and in the reads' words.
  it.each([
    ['patch', '', { permissionMode: 'no-such-mode', title: 5 }],
    ['post', '/opened', {}],
  ] as const)('%s /:id%s refuses a private chat before its body', async (verb, tail, body) => {
    const hand = await request(server).get(`/api/sessions/${PRIVATE}/canvas`).set(AGENT);
    const moved = await request(server)
      [verb](`/api/sessions/${PRIVATE}${tail}`)
      .set(AGENT)
      .send(body);
    expect(moved.status).toBe(404);
    expect(moved.body).toEqual({ ...hand.body, detail: hand.body.title });
    expect(fakeRuntime.updateSession).not.toHaveBeenCalled();
  });

  // The reads the mount serves fold the guard in (DOR-4978): the hand route's
  // refusal, plus a `detail` that repeats its title, as every mount refusal has.
  it.each([['/settings'], ['/runtime-type'], ['/chat-messages'], ['/limit-history']])(
    'get /:id%s refuses a private chat as a hand route does',
    async (tail) => {
      const hand = await request(server).get(`/api/sessions/${PRIVATE}/messages`).set(AGENT);
      const moved = await request(server).get(`/api/sessions/${PRIVATE}${tail}`).set(AGENT);

      expect(moved.status).toBe(hand.status);
      expect(moved.body).toEqual({ ...hand.body, detail: hand.body.title });
    }
  );

  it.each([['/settings'], ['/runtime-type'], ['/chat-messages'], ['/limit-history']])(
    "get /:id%s refuses an id that is not a chat in the hand route's words",
    async (tail) => {
      const hand = await request(server).get('/api/sessions/not-a-chat/messages');
      const moved = await request(server).get(`/api/sessions/not-a-chat${tail}`);

      expect(moved.status).toBe(400);
      expect(moved.body).toEqual(hand.body);
    }
  );

  // Stopping a chat or a task, reading its queue, answering it and where it could continue are a person's
  // (DOR-4978, Security R2): an agent is refused before the chat is looked up.
  it.each([
    ['post', '/interrupt', AGENT],
    ['post', '/answers', AGENT],
    ['delete', '/tasks/t1', AGENT],
    ['get', '/queue', AGENT],
    ['get', '/continue-options', AGENT],
  ] as const)('%s /:id%s is person_only to %o', async (verb, tail, headers) => {
    const res = await request(server)[verb](`/api/sessions/${PRIVATE}${tail}`).set(headers);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
  });

  // The session read guard's one refusal on `/continue-options` (an agent, a chat it may not
  // read) now comes from the capability's person audience, before any chat is looked up: a
  // private chat, agent work and a chat that does not exist get one answer (Security R2).
  it('refuses an agent where a chat could continue before looking the chat up', async () => {
    const missing = '00000000-0000-4000-8000-0000000000d4';
    const answers = await Promise.all(
      [PRIVATE, WORK, missing].map((id) =>
        request(server).get(`/api/sessions/${id}/continue-options`).set(AGENT)
      )
    );
    for (const res of answers) {
      expect(res.status).toBe(403);
      expect(res.body).toEqual(answers[0]!.body);
      expect(res.body.code).toBe('person_only');
    }
    expect(fakeRuntime.getSession).not.toHaveBeenCalled();
  });

  // A key that isn't one live per-user key gets the gate's one 401 before any route runs,
  // with login off too (DOR-5313). A live key reads as a program, never the person
  // (presented-key.integration.test.ts, with a real key).
  it.each([
    ['post', '/interrupt'],
    ['get', '/queue'],
  ] as const)('%s /:id%s refuses a key DorkOS cannot verify', async (verb, tail) => {
    const res = await request(server)
      [verb](`/api/sessions/${PRIVATE}${tail}`)
      .set({ Authorization: 'Bearer some-key' });

    expect(res.status).toBe(401);
    expect(fakeRuntime.getSession).not.toHaveBeenCalled();
  });

  it("lets the app read a person's own chat through the moved reads", async () => {
    const res = await request(server).get(`/api/sessions/${PRIVATE}/settings`);

    expect(res.status).toBe(200);
  });

  // `/limit-history` answers its own 404 for a session that never hit a limit.
  const pastTheGuard = everyRoute.filter(([, tail]) => tail !== '/limit-history');
  it.each(pastTheGuard)('%s /:id%s on agent work passes the guard', async (verb, tail) => {
    const target = tail === '/fork' ? '/fork?cwd=/mock/home/project' : tail;
    const path = `/api/sessions/${WORK}${target}`;
    if (tail === '/fork') fakeRuntime.forkSession.mockResolvedValueOnce(sessionRow('fixture-fork'));
    const res = await request(server)[verb](path).set(AGENT).send({ content: 'hello' });
    if (tail === '/fork') expect(fakeRuntime.forkSession.mock.calls[0]?.[1]).toBe(WORK);
    expect(res.body.code).not.toBe('session_not_found');
  });

  it('lets an agent start a new chat, and not reuse a private id to do it', async () => {
    const NEW = '00000000-0000-4000-8000-0000000000c3';
    const { runtimeRegistry } = await import('../../services/core/runtime-registry.js');
    vi.mocked(runtimeRegistry.resolveForSessionWithOwnership).mockImplementation(async (id) => ({
      runtime: fakeRuntime as never,
      bound: id !== NEW,
    }));
    fakeRuntime.getSession.mockImplementation(async (_cwd, id) =>
      id === NEW ? null : sessionRow(id)
    );

    const fresh = await request(server)
      .post(`/api/sessions/${NEW}/messages`)
      .set(AGENT)
      // An ordinary project folder: the default one can hold the data folder (DOR-4060).
      .send({ content: 'hello', create: true, cwd: '/mock/home/project' });
    expect(fresh.body.code).not.toBe('session_not_found');
    // Its own work, not a person's chat, so it can read what it started.
    expect(vi.mocked(runtimeRegistry.persistSessionRuntime)).toHaveBeenCalledWith(
      NEW,
      'fake',
      { kind: 'agent-launch', launchedBy: 'unidentified' },
      undefined
    );

    const reused = await request(server)
      .post(`/api/sessions/${PRIVATE}/messages`)
      .set(AGENT)
      .send({ content: 'hello', create: true });
    expect(reused.status).toBe(404);
  });
});

describe('a session route nobody listed', () => {
  /**
   * The session routes with one more `:id` route on the end, registered the way
   * a future route would be: with nothing in front of it.
   */
  function probe(sessionId: string, headers: Record<string, string> = {}, tail = '/zz-probe') {
    const router = createSessionRoutes();
    router.get('/:id/zz-probe', (c) => c.json({ reached: true }));
    const app = new Hono<ApiEnv>().route('/api/sessions', router);
    const incoming = { headers, socket: { remoteAddress: '127.0.0.1' } };
    return app.request(`/api/sessions/${sessionId}${tail}`, { headers }, { incoming } as never);
  }
  const agent = { 'x-dorkos-agent': 'agent-token' };

  it("is guarded: a person's own chat is 404 to an agent, as on every listed route", async () => {
    const res = await probe(PRIVATE, agent);

    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe('session_not_found');
  });

  it('lets agent work, the owner and an id that is not a session through', async () => {
    expect((await probe(WORK, agent)).status).toBe(200);
    expect((await probe(PRIVATE)).status).toBe(200);
    expect((await probe('not-a-session', agent)).status).toBe(200);
  });

  it('leaves a path no route answers to the 404 any unknown path gets', async () => {
    const res = await probe(PRIVATE, agent, '/zz-nothing');

    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('session_not_found');
  });

  it('runs the guard once per request', async () => {
    const lookup = vi.fn(
      (ids: readonly string[]) => new Map(ids.map((id) => [id, 'space'] as const))
    );
    initSessionVisibility(lookup);

    expect((await probe(WORK, agent)).status).toBe(200);
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});

describe('the owner reading sessions', () => {
  it.each(reads)('%s reads their own chat', async (_name, path) => {
    expect((await request(server).get(path(PRIVATE))).status).toBe(200);
  });

  it('lists every session', async () => {
    const list = await request(server).get('/api/sessions');
    // Same activity time: the higher id first, the tie-break a page cursor needs (DOR-4982).
    expect(list.body.sessions.map((s: { id: string }) => s.id)).toEqual([WORK, PRIVATE]);
  });
});
