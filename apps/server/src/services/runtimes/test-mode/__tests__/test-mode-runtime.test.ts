import { describe, it, expect, afterEach, vi } from 'vitest';
import type { McpAppServerConnection } from '@dorkos/shared/agent-runtime';
import type { SessionEvent, SessionListEvent } from '@dorkos/shared/session-stream';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  disposeProjector,
  getOrCreateProjector,
} from '../../../session/session-state-projector.js';
import { SessionEventStore, setSessionEventStore } from '../../../session/index.js';
import { triggerTurn } from '../../../session/trigger-turn.js';
import { scenarioStore } from '../scenario-store.js';
import { heldProcesses } from '../held-process.js';
import { interactionGate } from '../interaction-gate.js';
import { TestModeRuntime } from '../test-mode-runtime.js';

// Purpose: Decision 1 / runtime-agnosticism end-to-end (ADR-0263). The
// stateless test-mode adapter drives the FULL snapshot/subscribe/list contract
// with NO native transcript store: history is reconstructed from the
// DorkOS-owned EventLog, live events come from the projector's seq'd stream,
// and discovery needs no filesystem watch. If these pass, the contract has no
// baked-in JSONL/file assumptions.

const SESSION_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const CTX = { cwd: '/projects/test', permissionMode: 'default' as const };

/**
 * Trigger a turn exactly the way `POST /:id/messages` does (trigger-only,
 * ADR-0264) and wait for the detached turn to settle.
 *
 * @param settledLifecycle - The lifecycle the projection settles into once the
 *   turn closes (`'error'` for the error scenario, `'idle'` otherwise).
 */
async function runTurn(
  runtime: TestModeRuntime,
  sessionId: string,
  content: string,
  settledLifecycle: 'idle' | 'error' = 'idle'
) {
  const projector = getOrCreateProjector(sessionId, CTX.cwd);
  const result = await triggerTurn({
    sessionId,
    clientId: 'test-client',
    content,
    cwd: CTX.cwd,
    projector,
    deps: {
      acquireLock: (sid, cid, res, token) => runtime.acquireLock(sid, cid, res, token),
      releaseLock: (sid, cid, token) => runtime.releaseLock(sid, cid, token),
      sendMessage: (sid, text, opts) => runtime.sendMessage(sid, text, opts),
      interruptQuery: (sid) => runtime.interruptQuery(sid),
      getInternalSessionId: (sid) => runtime.getInternalSessionId(sid),
      rekeyProjector: () => {},
      getCapabilities: () => runtime.getCapabilities(),
    },
  });
  expect(result.accepted).toBe(true);
  // The turn runs detached; settle = the projected lifecycle leaves streaming.
  await vi.waitFor(() => {
    expect(projector.getStatus().lifecycle).toBe(settledLifecycle);
  });
}

/** Collect the first `n` events from a (potentially infinite) live stream. */
async function take(iterable: AsyncIterable<SessionEvent>, n: number): Promise<SessionEvent[]> {
  const out: SessionEvent[] = [];
  for await (const event of iterable) {
    out.push(event);
    if (out.length >= n) break;
  }
  return out;
}

afterEach(() => {
  disposeProjector(SESSION_A);
  disposeProjector(SESSION_B);
});

describe('TestModeRuntime — stateless log-backed contract adapter', () => {
  it('getSessionSnapshot reconstructs full history from the EventLog (no native store)', async () => {
    const runtime = new TestModeRuntime();
    await runTurn(runtime, SESSION_A, 'Hello');

    const snap = await runtime.getSessionSnapshot(CTX, SESSION_A);

    expect(snap.messages).toEqual([
      { id: 'user-1', role: 'user', content: 'Hello', timestamp: expect.any(String) },
      { id: 'assistant-1', role: 'assistant', content: 'Echo: Hello' },
    ]);
    expect(snap.inProgressTurn).toBeNull();
    expect(snap.status.lifecycle).toBe('idle');
    expect(snap.status.model).toBe('claude-haiku-4-5');
    expect(snap.pendingInteractions).toEqual([]);
    expect(snap.cursor).toBeGreaterThan(0);
  });

  it('continues a scripted chat under the same ID after rebuilding from the event store', async () => {
    const store = new SessionEventStore(createTestDb());
    setSessionEventStore(store);
    try {
      const first = new TestModeRuntime();
      getOrCreateProjector(SESSION_A, CTX.cwd, { persist: 'history' });
      await runTurn(first, SESSION_A, 'first');
      expect(await first.listSessions(CTX.cwd)).toMatchObject([{ id: SESSION_A }]);
      disposeProjector(SESSION_A);

      const resumed = new TestModeRuntime();
      expect(await resumed.listSessions(CTX.cwd)).toEqual([]);
      const snapshot = await resumed.getSessionSnapshot(CTX, SESSION_A);
      expect(snapshot.messages).toMatchObject([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'Echo: first' },
      ]);
      await runTurn(resumed, SESSION_A, 'second');
      expect(await resumed.listSessions(CTX.cwd)).toMatchObject([{ id: SESSION_A }]);
      expect(await resumed.getMessageHistory(CTX.cwd, SESSION_A)).toMatchObject([
        ...snapshot.messages,
        { role: 'user', content: 'second' },
        { role: 'assistant', content: 'Echo: second' },
      ]);
    } finally {
      setSessionEventStore(undefined);
    }
  });

  it('subscribeSession replays the gap from the log, then continues live', async () => {
    const runtime = new TestModeRuntime();
    await runTurn(runtime, SESSION_A, 'first');

    // Resume from mid-turn-1: cursor 2 = after turn_start + status_change.
    const replayed = await take(runtime.subscribeSession(CTX, SESSION_A, 2), 2);
    expect(replayed.map((e) => e.type)).toEqual(['text_delta', 'turn_end']);
    expect(replayed[0]).toMatchObject({ seq: 3, text: 'Echo: first' });

    // The same subscription path continues into the NEXT turn live.
    const live = take(runtime.subscribeSession(CTX, SESSION_A, 4), 4);
    await runTurn(runtime, SESSION_A, 'second');
    expect((await live).map((e) => e.type)).toEqual([
      'turn_start',
      'status_change',
      'text_delta',
      'turn_end',
    ]);
  });

  it('subscribeSessionList emits the tracked inventory, then live upserts — no filesystem watch', async () => {
    const runtime = new TestModeRuntime();
    await runTurn(runtime, SESSION_A, 'Hello lake');

    const iterator = runtime.subscribeSessionList(CTX)[Symbol.asyncIterator]();

    // Inventory: the session tracked by its first triggered message.
    const first = await iterator.next();
    expect(first.done).toBe(false);
    const inventory = first.value as Extract<SessionListEvent, { type: 'session_upserted' }>;
    expect(inventory.type).toBe('session_upserted');
    expect(inventory.session).toMatchObject({
      id: SESSION_A,
      title: 'Hello lake',
      lastMessagePreview: 'Hello lake',
      cwd: '/projects/test',
    });

    // Live: a NEW session's first message upserts while subscribed.
    const next = iterator.next();
    await runTurn(runtime, SESSION_B, 'Hello fruit');
    const liveEvent = (await next).value as Extract<SessionListEvent, { type: 'session_upserted' }>;
    expect(liveEvent.type).toBe('session_upserted');
    expect(liveEvent.session.id).toBe(SESSION_B);

    await iterator.return?.();
  });

  it('resetTrackedSessions disposes projectors — a reused id gets a FRESH session, not resurrected history', async () => {
    // The projector is the runtime's ONLY persistence: a reset that cleared
    // metadata but left projectors would resurrect pre-reset history on the
    // next snapshot for a reused id (review finding, /api/test/reset).
    const runtime = new TestModeRuntime();
    await runTurn(runtime, SESSION_A, 'before reset');

    // A live list subscriber sees the teardown as session_removed.
    const iterator = runtime.subscribeSessionList(CTX)[Symbol.asyncIterator]();
    await iterator.next(); // drain the inventory upsert
    const removal = iterator.next();

    runtime.resetTrackedSessions();

    expect((await removal).value).toEqual({ type: 'session_removed', sessionId: SESSION_A });
    await iterator.return?.();

    expect(await runtime.getMessageHistory('/projects/test', SESSION_A)).toEqual([]);
    const snap = await runtime.getSessionSnapshot(CTX, SESSION_A);
    expect(snap.messages).toEqual([]);
    expect(snap.cursor).toBe(0);
    expect(await runtime.listSessions('/projects/test')).toEqual([]);
  });

  it('resetTrackedSessions also clears the DURABLE store — a reused id reads empty from SQLite', async () => {
    // The e2e regression (DOR-334): with a durable SessionEventStore wired,
    // completed turns are flushed to SQLite and `getMessageHistory` reads it
    // FIRST. A reset that disposed only the in-memory projector left those rows,
    // so a reused id resurrected pre-reset history straight from the store.
    const store = new SessionEventStore(createTestDb());
    setSessionEventStore(store);
    try {
      const runtime = new TestModeRuntime();
      // Opt the projector into persistence (the real trigger path does this for
      // log-backed runtimes) so the turn flushes to the durable store.
      getOrCreateProjector(SESSION_A, CTX.cwd, { persist: 'history' });
      await runTurn(runtime, SESSION_A, 'before reset');

      // The turn landed in the durable store, and history reads it back.
      expect(store.readAll(SESSION_A).length).toBeGreaterThan(0);
      expect(await runtime.getMessageHistory('/projects/test', SESSION_A)).not.toEqual([]);

      runtime.resetTrackedSessions();

      // Both tiers are clear: the SQLite rows are gone AND the reused id reads empty.
      expect(store.readAll(SESSION_A)).toEqual([]);
      expect(await runtime.getMessageHistory('/projects/test', SESSION_A)).toEqual([]);
    } finally {
      setSessionEventStore(undefined);
    }
  });
});

describe('TestModeRuntime — deliverIntoTurn (the honest steer/stage receipt, task 4.4)', () => {
  afterEach(() => {
    interactionGate.reset();
    heldProcesses.reset();
  });

  it('delivers a steer when the session holds a process AND a turn is open', async () => {
    const runtime = new TestModeRuntime();
    heldProcesses.setEnabled(SESSION_A, true);
    await runTurn(runtime, SESSION_A, 'warm it up');
    // Open a scripted turn the way sendMessage does — now there is one to join.
    interactionGate.open(SESSION_A);
    const result = await runtime.deliverIntoTurn(SESSION_A, 'also check the tests', {
      mode: 'steer',
      messageId: 'steer-2',
    });
    expect(result).toEqual({ delivered: true });
  });

  // The pairing DOR-1268 shipped and nothing above the unit layer could stage
  // before DOR-1326: the RUNTIME declares steer, the SESSION cannot take one.
  // A turn is plainly running and the steer is still refused, because the
  // mechanism a steer pushes into is not under this session.
  it('refuses a steer on a session holding no process, even with a turn open', async () => {
    const runtime = new TestModeRuntime();
    interactionGate.open(SESSION_A);
    const result = await runtime.deliverIntoTurn(SESSION_A, 'change course', {
      mode: 'steer',
      messageId: 'steer-3',
    });
    expect(result).toEqual({ delivered: false, reason: 'no-open-turn' });
  });

  // The state the fake used to get wrong, and it is reachable two ways: opted in
  // before the first turn (here), and opted in after a reap. `canStageSession`
  // says yes in both, so the server takes the NATIVE route — and a refusal that
  // is not `unsupported` cannot be folded, so the person's words would have been
  // queued as an ordinary message that provokes a reply. Claude-code warms and
  // appends here; so does this now.
  it('warms an opted-in session that has not run a turn, and stages onto it', async () => {
    const runtime = new TestModeRuntime();
    heldProcesses.setEnabled(SESSION_A, true);
    expect(runtime.canStageSession(SESSION_A)).toBe(true);
    expect(runtime.getSessionWarmth(SESSION_A)).toBe('cold');

    const result = await runtime.deliverIntoTurn(SESSION_A, 'attach this', {
      mode: 'stage',
      messageId: 'stage-2',
    });

    expect(result).toEqual({ delivered: true });
    // Warmed by the stage, exactly as the pump warms a cold session to reach a
    // transcript — and the answer `canStageSession` gave is now true of the
    // session as well as of its next turn.
    expect(runtime.getSessionWarmth(SESSION_A)).toBe('warm');
  });
});

describe("scenario 'error' — turn-failure contract (spec additional-agent-runtimes 4.1)", () => {
  afterEach(() => {
    scenarioStore.reset();
  });

  it("closes the turn with turn_end{terminalReason:'error'} and settles lifecycle 'error'", async () => {
    scenarioStore.setDefault('error');
    const runtime = new TestModeRuntime();
    const live = take(runtime.subscribeSession(CTX, SESSION_A, 0), 4);

    await runTurn(runtime, SESSION_A, 'boom', 'error');

    // Durable stream: the terminalReason-only session_status is dropped by the
    // normalizer, but the typed error StreamEvent rides the stream (rendered
    // inline live, latched into lastError), followed by the closing turn_end
    // CARRYING the reason — the one turn-failure signal every runtime shares
    // (drives TurnFailedNotice).
    const events = await live;
    expect(events.map((e) => e.type)).toEqual(['turn_start', 'status_change', 'error', 'turn_end']);
    expect(events[2]).toMatchObject({
      type: 'error',
      message: 'Simulated error from TestModeRuntime',
      code: 'simulated_error',
      category: 'execution_error',
    });
    expect(events[3]).toMatchObject({ type: 'turn_end', terminalReason: 'error' });

    const snap = await runtime.getSessionSnapshot(CTX, SESSION_A);
    expect(snap.status.lifecycle).toBe('error');
    expect(snap.status.lastError).toMatchObject({
      message: 'Simulated error from TestModeRuntime',
      code: 'simulated_error',
    });
  });
});

// Purpose: `getMcpStatus` is what the managed-MCP OAuth browser spec reads to
// decide whether a server row says "Needs sign-in" or "Connected", and it had no
// unit coverage at all — inverting its bearer check left every suite green. The
// e2e can only ever see the two states its own fixture produces, so the rule
// itself is pinned here.
describe('TestModeRuntime.getMcpStatus', () => {
  /** A runtime wired to a resolver that returns `servers` for any cwd. */
  const withServers = (servers: Record<string, McpAppServerConnection>) => {
    const runtime = new TestModeRuntime();
    runtime.setManagedMcpServers({ injectableServersForCwd: () => servers });
    return runtime;
  };

  /** An injected managed-server connection with the given transport and headers. */
  const connection = (
    transport: 'http' | 'sse' | 'stdio',
    headers: Record<string, string> | undefined
  ) => ({ transport, url: 'http://localhost:1/mcp', headers }) as McpAppServerConnection;

  const BEARER = { Authorization: 'Bearer tok-123' };

  it.each([
    { case: 'http with a bearer injected', transport: 'http', headers: BEARER, is: 'connected' },
    {
      case: 'http with no headers at all',
      transport: 'http',
      headers: undefined,
      is: 'needs-auth',
    },
    { case: 'http with an empty header map', transport: 'http', headers: {}, is: 'needs-auth' },
    {
      case: 'http with a non-auth header',
      transport: 'http',
      headers: { 'X-Trace': 'yes' },
      is: 'needs-auth',
    },
    // A bare scheme with no token behind it is not a credential.
    {
      case: 'http with an empty bearer token',
      transport: 'http',
      headers: { Authorization: 'Bearer ' },
      is: 'needs-auth',
    },
    { case: 'sse with a bearer injected', transport: 'sse', headers: BEARER, is: 'connected' },
    { case: 'sse with no bearer', transport: 'sse', headers: undefined, is: 'needs-auth' },
    // stdio needs no token; it is connected whatever the headers say.
    { case: 'stdio with no headers', transport: 'stdio', headers: undefined, is: 'connected' },
    { case: 'stdio with a bearer anyway', transport: 'stdio', headers: BEARER, is: 'connected' },
  ] as const)('reports $case as $is', ({ transport, headers, is }) => {
    const status = withServers({ granola: connection(transport, headers) }).getMcpStatus(
      '/projects/test'
    );
    expect(status).toEqual([{ name: 'granola', type: transport, status: is, scope: 'managed' }]);
  });
});

/**
 * The declared first-turn rename (DOR-2015).
 *
 * A real claude-code session is renamed to the SDK's own id mid-first-turn, and
 * that rename moves the projector, the lock, the route the window is on and the
 * session's canvas. Test mode has no SDK to mint an id, so `/api/test/canonical-id`
 * declares one and this is the contract the browser leg stands on.
 *
 * Seeded defects, each run red before the code stood: answering the declared id
 * from `getInternalSessionId` straight away (the turn then starts already
 * renamed, and nothing ever rekeys); and leaving the tracked metadata under the
 * old id (the session list keeps a row the projector no longer backs).
 */
describe('TestModeRuntime — a declared first-turn rename', () => {
  const CANONICAL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  it('stays quiet until the turn starts, then renames mid-turn', async () => {
    const runtime = new TestModeRuntime();
    runtime.ensureSession(SESSION_A, { cwd: CTX.cwd, permissionMode: CTX.permissionMode });
    runtime.declareCanonicalSessionId(SESSION_A, CANONICAL);

    // Declaring is inert: the turn has to begin under the id the client minted,
    // or there is no rename to carry anything across.
    expect(runtime.getInternalSessionId(SESSION_A)).toBeUndefined();

    const rekeys: [string, string][] = [];
    const projector = getOrCreateProjector(SESSION_A, CTX.cwd);
    const result = await triggerTurn({
      sessionId: SESSION_A,
      clientId: 'test-client',
      content: 'hello',
      cwd: CTX.cwd,
      projector,
      deps: {
        acquireLock: (sid, cid, res, token) => runtime.acquireLock(sid, cid, res, token),
        releaseLock: (sid, cid, token) => runtime.releaseLock(sid, cid, token),
        sendMessage: (sid, text, opts) => runtime.sendMessage(sid, text, opts),
        interruptQuery: (sid) => runtime.interruptQuery(sid),
        getInternalSessionId: (sid) => runtime.getInternalSessionId(sid),
        rekeyProjector: (oldId, newId) => rekeys.push([oldId, newId]),
        getCapabilities: () => runtime.getCapabilities(),
      },
    });
    expect(result.accepted).toBe(true);
    await vi.waitFor(() => {
      expect(rekeys).toEqual([[SESSION_A, CANONICAL]]);
    });
    expect(runtime.getInternalSessionId(SESSION_A)).toBe(CANONICAL);
    // And the tracked metadata went with it, so the session list and the
    // projector agree about what this session is called.
    expect(await runtime.getSession(CTX.cwd, CANONICAL)).not.toBeNull();
    expect(await runtime.getSession(CTX.cwd, SESSION_A)).toBeNull();
    expect(await runtime.findSession(CANONICAL)).toMatchObject({ id: CANONICAL, cwd: CTX.cwd });
    expect(await runtime.findSession(SESSION_A)).toBeNull();
    // Another registered runtime must not claim the renamed session when the
    // ID-only read probes the native stores before a binding is available.
    expect(await new TestModeRuntime('test-mode-b').findSession(CANONICAL)).toBeNull();
  });
});
