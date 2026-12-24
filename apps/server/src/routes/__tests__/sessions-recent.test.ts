import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
/**
 * @vitest-environment node
 *
 * Integration tests for `GET /api/sessions/recent` (DOR-329): query validation
 * (limit 1-50, default 10) and the `{ sessions, agentActivity, warnings }`
 * response envelope. Agent paths are resolved from a stub mesh registry on
 * `sessionLocals.meshCore`; sessions come from a single `FakeAgentRuntime`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { Session } from '@dorkos/shared/types';

vi.mock('../../lib/boundary.js', () => ({
  validateBoundary: vi.fn(async (p: string) => p),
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

vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: {
    status: { enabled: false, connected: false, url: null, port: null, startedAt: null },
  },
}));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: vi.fn().mockReturnValue(null),
    set: vi.fn(),
  },
}));

vi.mock('@dorkos/shared/manifest', () => ({
  readManifest: vi.fn(async () => null),
}));

import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { composedListener, withTurnControls } from '../../http/__tests__/composed-listener.js';
import type { SessionRouteDeps } from '../../routes/sessions.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';

const admission = new MainRequestAdmission();
/** What the session routes read; the tests change it between requests. */
const sessionLocals: Record<string, unknown> = {};
const testServer = listeningServer(
  // `GET /recent` is `sessions.list_recent` on the capability mount (DOR-4978).
  composedListener(admission, withTurnControls({ sessions: sessionLocals as SessionRouteDeps }))
);

function makeSession(id: string, updatedAt: string, cwd: string): Session {
  return {
    id,
    title: `Session ${id}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
    permissionMode: 'default',
    runtime: 'fake-a',
    cwd,
  };
}

/** Stub the mesh registry the route reads off sessionLocals. */
function setAgentPaths(paths: string[]): void {
  sessionLocals.meshCore = {
    listWithPaths: () =>
      paths.map((projectPath) => ({ id: projectPath, name: 'agent', projectPath })),
  };
}

describe('GET /api/sessions/recent', () => {
  let runtime: FakeAgentRuntime;
  // Two more runtimes, registered for EVERY test rather than inside the one
  // that needs them: the registry is process-global with no unregister, so a
  // test-local registration would leak into whatever ran next.
  let quiet: FakeAgentRuntime;
  let broken: FakeAgentRuntime;

  beforeEach(() => {
    const db = createTestDb();
    runtime = new FakeAgentRuntime('fake-a');
    quiet = new FakeAgentRuntime('fake-b');
    broken = new FakeAgentRuntime('fake-c');
    runtimeRegistry.setDb(db);
    runtimeRegistry.register(runtime);
    runtimeRegistry.register(quiet);
    runtimeRegistry.register(broken);
    runtimeRegistry.setDefault('fake-a');
    // Silent unless a test says otherwise, so they contribute no rows and no
    // warnings to the cases that are not about them.
    quiet.listSessions.mockResolvedValue([]);
    broken.listSessions.mockResolvedValue([]);
    setAgentPaths([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
    delete sessionLocals.meshCore;
    delete sessionLocals.resolveTaskOrigins;
    delete sessionLocals.resolveRoomOrigins;
  });

  it('returns the { sessions, agentActivity, warnings } envelope', async () => {
    setAgentPaths(['/p1']);
    runtime.listSessions.mockImplementation((dir: string) =>
      Promise.resolve(dir === '/p1' ? [makeSession('s1', '2026-03-01T00:00:00.000Z', '/p1')] : [])
    );

    const res = await request(testServer).get('/api/sessions/recent');

    expect(res.status).toBe(200);
    expect(res.body.sessions.map((s: Session) => s.id)).toEqual(['s1']);
    expect(res.body.agentActivity).toEqual({ '/p1': '2026-03-01T00:00:00.000Z' });
    expect(res.body.warnings).toEqual([]);
  });

  it('comes a page at a time, and agentActivity covers every agent on each page', async () => {
    const paths = Array.from({ length: 15 }, (_, i) => `/p${String(i).padStart(2, '0')}`);
    setAgentPaths(paths);
    runtime.listSessions.mockImplementation((dir: string) =>
      Promise.resolve([makeSession(`s-${dir}`, `2026-03-${dir.slice(-2)}T00:00:00.000Z`, dir)])
    );

    const first = await request(testServer).get('/api/sessions/recent?limit=10');
    expect(first.body.sessions).toHaveLength(10);
    expect(Object.keys(first.body.agentActivity)).toHaveLength(15);
    const cursor = encodeURIComponent(first.body.nextCursor);
    const next = await request(testServer).get(`/api/sessions/recent?limit=10&cursor=${cursor}`);
    expect(next.body.sessions.map((s: Session) => s.id)).toEqual(
      ['/p04', '/p03', '/p02', '/p01', '/p00'].map((p) => `s-${p}`)
    );
    expect(next.body.nextCursor).toBeNull();
  });

  it('refuses a cursor it did not give instead of starting over', async () => {
    const res = await request(testServer).get('/api/sessions/recent?cursor=not-a-cursor');
    expect(res.status).toBe(400);
  });

  it('honors an explicit valid limit', async () => {
    const paths = Array.from({ length: 5 }, (_, i) => `/p${i}`);
    setAgentPaths(paths);
    runtime.listSessions.mockImplementation((dir: string) =>
      Promise.resolve([makeSession(`s-${dir}`, `2026-03-0${dir.slice(-1)}T00:00:00.000Z`, dir)])
    );

    const res = await request(testServer).get('/api/sessions/recent?limit=3');

    expect(res.status).toBe(200);
    expect(res.body.sessions).toHaveLength(3);
  });

  it('rejects a limit below 1', async () => {
    const res = await request(testServer).get('/api/sessions/recent?limit=0');
    expect(res.status).toBe(400);
  });

  it('rejects a limit above 200', async () => {
    const res = await request(testServer).get('/api/sessions/recent?limit=201');
    expect(res.status).toBe(400);
  });

  it('rejects a non-numeric limit', async () => {
    const res = await request(testServer).get('/api/sessions/recent?limit=abc');
    expect(res.status).toBe(400);
  });

  it('returns an empty envelope when no agents are registered', async () => {
    setAgentPaths([]);
    const res = await request(testServer).get('/api/sessions/recent');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sessions: [], nextCursor: null, agentActivity: {}, warnings: [] });
  });

  it('applies the Pulse task-origin overlay (session-origin-legibility)', async () => {
    setAgentPaths(['/p1']);
    // Classified user by the head-scan (e.g. a direct-branch Pulse run whose
    // marker never made it into JSONL) — the Pulse-run overlay is the only
    // thing that can catch and re-tag this session as `task`.
    runtime.listSessions.mockImplementation((dir: string) =>
      Promise.resolve(dir === '/p1' ? [makeSession('s1', '2026-03-01T00:00:00.000Z', '/p1')] : [])
    );
    sessionLocals.resolveTaskOrigins = (sessionIds: string[]) =>
      sessionIds.includes('s1') ? new Map([['s1', { taskName: 'daily-digest' }]]) : new Map();

    const res = await request(testServer).get('/api/sessions/recent');

    expect(res.status).toBe(200);
    const session = res.body.sessions.find((s: Session) => s.id === 's1');
    expect(session.origin).toBe('task');
    expect(session.originLabel).toBe('Scheduled task · daily-digest');
  });

  // The other overlay, and the one nothing else can do: a room turn leaves no
  // marker in its transcript, so without this the recents list draws the room
  // AND the run underneath it as two rows for one conversation.
  it('tags a room-bound session `room` and names the room it answers in', async () => {
    setAgentPaths(['/p1']);
    runtime.listSessions.mockImplementation((dir: string) =>
      Promise.resolve(
        dir === '/p1'
          ? [
              makeSession('s1', '2026-03-01T00:00:00.000Z', '/p1'),
              makeSession('s2', '2026-03-02T00:00:00.000Z', '/p1'),
            ]
          : []
      )
    );
    sessionLocals.resolveRoomOrigins = (sessionIds: string[]) =>
      sessionIds.includes('s1')
        ? new Map([['s1', { roomLabel: '#general', roomId: 'room-1' }]])
        : new Map();

    const res = await request(testServer).get('/api/sessions/recent');

    expect(res.status).toBe(200);
    const bound = res.body.sessions.find((s: Session) => s.id === 's1');
    expect(bound.origin).toBe('room');
    expect(bound.originLabel).toBe('#general');
    // The id, through the real route and real JSON — this is the seam the
    // client's room scope joins on, and a name it cannot join on safely
    // (DOR-1157). Pinned here as well as at the overlay unit, because a field
    // that survives the overlay and not the response is the failure that
    // matters to the reader.
    expect(bound.originRoomId).toBe('room-1');
    // …and the session no room is answering with is untouched, which is what
    // keeps ordinary conversations in the list.
    const loose = res.body.sessions.find((s: Session) => s.id === 's2');
    expect(loose.origin).toBeUndefined();
    expect('originRoomId' in loose).toBe(false);
  });

  // BC-16's server half. The point of the field is that it survives the whole
  // aggregation path — merge, sort, trim, three overlays, JSON serialization —
  // as a real instant from ONE runtime and as nothing at all from another, in
  // the same response, while a third runtime is down.
  it('carries userLastMessageAt from the runtime that can say, omits it for the one that cannot, and still degrades', async () => {
    setAgentPaths(['/p1']);

    // The person wrote at 09:00; the agent kept working until 11:00, which is
    // what `updatedAt` records. A relabelled `updatedAt` fails this.
    runtime.listSessions.mockResolvedValue([
      {
        ...makeSession('s-knows', '2026-03-01T11:00:00.000Z', '/p1'),
        userLastMessageAt: '2026-03-01T09:00:00.000Z',
      },
    ]);
    quiet.listSessions.mockResolvedValue([
      { ...makeSession('s-quiet', '2026-03-01T10:00:00.000Z', '/p1'), runtime: 'fake-b' },
    ]);
    broken.listSessions.mockRejectedValue(new Error('backend down'));

    const res = await request(testServer).get('/api/sessions/recent');

    expect(res.status).toBe(200);
    const knows = res.body.sessions.find((s: Session) => s.id === 's-knows');
    expect(knows.userLastMessageAt).toBe('2026-03-01T09:00:00.000Z');
    expect(Date.parse(knows.userLastMessageAt)).toBeLessThan(Date.parse(knows.updatedAt));

    // Omission, never a guess: the key is absent from the JSON body entirely —
    // not null, not an empty string, not this row's updatedAt.
    const quietRow = res.body.sessions.find((s: Session) => s.id === 's-quiet');
    expect(quietRow).toBeDefined();
    expect('userLastMessageAt' in quietRow).toBe(false);

    // …and the runtime that could not answer at all is still reported as
    // degraded rather than silently shrinking the list (ADR-0310).
    expect(res.body.warnings.map((w: { runtime: string }) => w.runtime)).toContain('fake-c');
  });

  // The session-level half of BC-16, through the real route. A room turn and a
  // scheduled run both reach the transcript as ordinary user text, so a runtime
  // legitimately reports a reading for them — and the route, which is the only
  // place that knows what they are, must take it back off.
  it('drops userLastMessageAt for the room and task rows the overlays identify', async () => {
    setAgentPaths(['/p1']);
    const wrote = '2026-03-01T09:00:00.000Z';
    runtime.listSessions.mockResolvedValue([
      { ...makeSession('s-room', '2026-03-01T11:00:00.000Z', '/p1'), userLastMessageAt: wrote },
      { ...makeSession('s-task', '2026-03-01T10:30:00.000Z', '/p1'), userLastMessageAt: wrote },
      { ...makeSession('s-yours', '2026-03-01T10:00:00.000Z', '/p1'), userLastMessageAt: wrote },
    ]);
    sessionLocals.resolveRoomOrigins = () =>
      new Map([['s-room', { roomLabel: '#general', roomId: 'room-1' }]]);
    sessionLocals.resolveTaskOrigins = () => new Map([['s-task', { taskName: 'nightly-sync' }]]);

    const res = await request(testServer).get('/api/sessions/recent');

    expect(res.status).toBe(200);
    const byId = new Map(res.body.sessions.map((s: Session) => [s.id, s]));
    expect('userLastMessageAt' in (byId.get('s-room') as object)).toBe(false);
    expect('userLastMessageAt' in (byId.get('s-task') as object)).toBe(false);
    // …and the conversation the operator actually typed in keeps its reading,
    // which is what makes this a gate rather than a blanket strip.
    expect((byId.get('s-yours') as Session).userLastMessageAt).toBe(wrote);
  });

  it('lets a scheduled task that posts into a room still read as the task', async () => {
    setAgentPaths(['/p1']);
    runtime.listSessions.mockImplementation((dir: string) =>
      Promise.resolve(dir === '/p1' ? [makeSession('s1', '2026-03-01T00:00:00.000Z', '/p1')] : [])
    );
    sessionLocals.resolveRoomOrigins = () =>
      new Map([['s1', { roomLabel: '#general', roomId: 'room-1' }]]);
    sessionLocals.resolveTaskOrigins = () => new Map([['s1', { taskName: 'daily-digest' }]]);

    const res = await request(testServer).get('/api/sessions/recent');

    expect(res.body.sessions[0].origin).toBe('task');
    expect(res.body.sessions[0].originLabel).toBe('Scheduled task · daily-digest');
    // …and it does not leave the room's id behind under a `task` origin, which
    // would be a room scope quietly claiming a run the wire calls a scheduled
    // one. Asserted on the serialized body: `res.json` omits `undefined`, so
    // this is the reading a client actually gets.
    expect('originRoomId' in res.body.sessions[0]).toBe(false);
  });
});
