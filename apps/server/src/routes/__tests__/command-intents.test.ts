import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
/**
 * Route tests for `POST /api/sessions/:id/command-intents/:intent` (DOR-109
 * task 2.5). Drives the runtime-fulfilled command-intent trigger end to end with
 * a `FakeAgentRuntime` and asserts the three contract branches: a supported
 * runtime returns 202, drives `executeCommandIntent`, and the resulting
 * `compact_boundary` reaches the durable projector and is observable on the
 * `/events` stream (`collectDurableEventsAt`); an unsupported runtime returns an
 * honest 422 WITHOUT calling the adapter; and an unknown `:intent` returns 422.
 * Mocking preamble mirrors `sessions-events.test.ts`.
 */
import type { AddressInfo } from 'node:net';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FakeAgentRuntime, collectDurableEventsAt } from '@dorkos/test-utils';

// Mock the directory boundary so the /events handler's boundaryRefusal against
// the default cwd doesn't require initBoundary() at startup (mirrors
// sessions-events.test.ts).
vi.mock('../../lib/boundary.js', () => ({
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

// Declared at module scope so the vi.mock factory closure can reference it;
// initialized in beforeEach so each test starts with a fresh spy instance.
let fakeRuntime: FakeAgentRuntime;

vi.mock('../../services/core/runtime-registry.js', () => ({
  runtimeRegistry: {
    computerRuntimeForAgentPath: () => undefined,
    getNativeSessionCwd: vi.fn(() => null),
    getDefault: vi.fn(() => fakeRuntime),
    get: vi.fn(() => fakeRuntime),
    getAllCapabilities: vi.fn(() => ({})),
    getDefaultType: vi.fn(() => 'fake'),
    resolveForSession: vi.fn(async () => fakeRuntime),
    getSessionRuntimeType: vi.fn(async () => 'fake'),
    persistSessionRuntime: vi.fn(async () => {}),
    getSessionSettings: vi.fn(async () => null),
    has: vi.fn(() => true),
  },
  RuntimeNotRegisteredError: class RuntimeNotRegisteredError extends Error {
    constructor(
      public readonly runtime: string,
      public readonly sessionId: string
    ) {
      super(`Session '${sessionId}' is owned by runtime '${runtime}', which is not registered.`);
      this.name = 'RuntimeNotRegisteredError';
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
import { setProductEventSink } from '../../lib/telemetry-events/product-events.js';
import {
  getOrCreateProjector,
  peekProjector,
  disposeProjector,
} from '../../services/session/session-state-projector.js';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import type { WaitReason } from '@dorkos/shared/run-schemas';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { resetMessageDispatcher } from '../../services/session/message-dispatcher.js';
import { createComputerTurnPort } from '../../services/session/turn-port/computer-turn-port.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../services/runs/index.js';

/** The turn port, as startup hands it to the session routes: the run record, installed per test. */
const turns = {
  handOver: (input: StartTurnInput) => getRunRecord()?.handOver(input),
  port: () => getRunRecord()?.port,
};

const admission = new MainRequestAdmission();
const testServer = listeningServer(
  composedListener(admission, withTurnControls({ sessions: { turns } }))
);

/** Base URL for raw SSE collection through the file-scoped listener. */
function testServerBaseUrl(): string {
  return `http://127.0.0.1:${(testServer.address() as AddressInfo).port}`;
}

/** Valid UUID for session ID params (routes validate UUID format). */
const SESSION_ID = '00000000-0000-4000-8000-0000000000c1';

beforeEach(() => {
  fakeRuntime = new FakeAgentRuntime();
  vi.clearAllMocks();
  // A compact operates on live context, so the handler's existence probe must
  // pass: report the session as present.
  fakeRuntime.hasSession.mockReturnValue(true);
  // Route /events through the SAME per-session projector the trigger feeds
  // (mirrors TestModeRuntime.subscribeSession), so collectDurableEventsAt observes
  // the boundary the adapter produced — the fake's default stub yields nothing.
  fakeRuntime.subscribeSession = vi.fn((ctx, sessionId, sinceCursor, signal) =>
    getOrCreateProjector(sessionId, ctx.cwd).subscribe(sinceCursor, signal)
  );
  installRecord();
});

/** The run record over a real computer face; `wait`, when given, is what admission answers. */
function installRecord(wait?: WaitReason): void {
  const computer = createComputerTurnPort({
    meshCore: () => undefined,
    roomSessionPlace: () => undefined,
    registry: runtimeRegistry,
  });
  installRunRecord(createTestDb(), {
    epoch: '01BOOTEPOCHCOMMANDINTENTS0',
    computer: () => computer,
    ownerHolds: () => true,
    ...(wait ? { admission: { admit: () => ({ wait }) } } : {}),
  });
}

afterEach(() => {
  resetMessageDispatcher();
  uninstallRunRecord();
  disposeProjector(SESSION_ID);
});

describe('POST /api/sessions/:id/command-intents/:intent', () => {
  it('supported runtime → 202, drives executeCommandIntent, compact_boundary reaches /events', async () => {
    // The happy path: the fake declares commandIntents.compact.supported (its
    // executeCommandIntent yields a synthetic compact_boundary), so the route
    // accepts the trigger, drives the adapter through the durable projector, and
    // the boundary is replayable on the single delivery path (/events).
    const res = await request(testServer).post(
      `/api/sessions/${SESSION_ID}/command-intents/compact`
    );

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ sessionId: SESSION_ID });
    expect(fakeRuntime.executeCommandIntent).toHaveBeenCalledWith(
      SESSION_ID,
      'compact',
      expect.objectContaining({ cwd: expect.any(String) })
    );

    // Wait for the detached run to settle so the replay below is deterministic.
    await vi.waitFor(() => {
      expect(peekProjector(SESSION_ID)?.getStatus().lifecycle).toBe('idle');
    });

    // Resume connect (?after=0) replays the run from the buffer — no snapshot —
    // so the projected boundary is observable on the durable stream.
    const collected = await collectDurableEventsAt(testServerBaseUrl(), SESSION_ID, {
      after: 0,
      until: (frames) => frames.some((f) => f.event === 'turn_end'),
    });
    const events = collected.frames.map((f) => f.event);
    expect(events).toContain('compact_boundary');
    expect(events).toContain('turn_end');
    expect(collected.frames.some((f) => f.event === 'snapshot')).toBe(false);
  });

  it('counts the compact’s turn in usage telemetry, as a message’s turn is (DOR-5696)', async () => {
    const sent: string[] = [];
    setProductEventSink((event) => sent.push(event.event));
    // A runtime the usage event knows; the fake's own name is not one.
    (fakeRuntime as { type: string }).type = 'codex';
    try {
      const res = await request(testServer).post(
        `/api/sessions/${SESSION_ID}/command-intents/compact`
      );
      expect(res.status).toBe(202);
      await vi.waitFor(() => expect(sent).toEqual(['agent_turn_completed']));
    } finally {
      setProductEventSink(null);
    }
  });

  it('threads optional body instructions through to the adapter', async () => {
    // `/compact <instructions>` rides the JSON body (review Important 1): the
    // route must forward the remainder into executeCommandIntent's opts, never
    // silently drop it.
    const res = await request(testServer)
      .post(`/api/sessions/${SESSION_ID}/command-intents/compact`)
      .send({ instructions: 'focus on the API changes' });

    expect(res.status).toBe(202);
    expect(fakeRuntime.executeCommandIntent).toHaveBeenCalledWith(
      SESSION_ID,
      'compact',
      expect.objectContaining({ instructions: 'focus on the API changes' })
    );

    await vi.waitFor(() => {
      expect(peekProjector(SESSION_ID)?.getStatus().lifecycle).toBe('idle');
    });
  });

  it('a body-less trigger passes no instructions (undefined) to the adapter', async () => {
    // Express 5 leaves req.body undefined on an empty POST — the bare trigger
    // must keep working and forward no instructions.
    const res = await request(testServer).post(
      `/api/sessions/${SESSION_ID}/command-intents/compact`
    );

    expect(res.status).toBe(202);
    expect(fakeRuntime.executeCommandIntent).toHaveBeenCalledWith(
      SESSION_ID,
      'compact',
      expect.objectContaining({ instructions: undefined })
    );

    await vi.waitFor(() => {
      expect(peekProjector(SESSION_ID)?.getStatus().lifecycle).toBe('idle');
    });
  });

  it('a malformed body (non-string instructions) → 400 and the adapter is NOT called', async () => {
    const res = await request(testServer)
      .post(`/api/sessions/${SESSION_ID}/command-intents/compact`)
      .send({ instructions: 42 });

    expect(res.status).toBe(400);
    expect(fakeRuntime.executeCommandIntent).not.toHaveBeenCalled();
  });

  it('unsupported runtime → 422 COMMAND_INTENT_UNSUPPORTED and the adapter is NOT called', async () => {
    // Honest gating: a runtime that declares compact unsupported must surface a
    // 422 and never reach executeCommandIntent — the composer keeps the text on
    // the client; this is the server half of "never a silent no-op".
    const caps = fakeRuntime.getCapabilities();
    fakeRuntime.getCapabilities.mockReturnValue({
      ...caps,
      commandIntents: { compact: { supported: false } },
    });

    const res = await request(testServer).post(
      `/api/sessions/${SESSION_ID}/command-intents/compact`
    );

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('not_supported');
    expect(fakeRuntime.executeCommandIntent).not.toHaveBeenCalled();
  });

  it('unknown :intent → 422 INVALID_COMMAND_INTENT and the adapter is NOT called', async () => {
    // A token that is not a runtime-fulfilled intent (e.g. a typo, or a
    // client-native intent that should never hit this route) is a client bug.
    const res = await request(testServer).post(
      `/api/sessions/${SESSION_ID}/command-intents/frobnicate`
    );

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('invalid_request');
    expect(fakeRuntime.executeCommandIntent).not.toHaveBeenCalled();
  });

  it.each([
    ['its agent is paused', 'paused', 409, 'agent_paused'],
    ['its account is out', 'account_out', 409, 'conflict'],
    ['the computer is full', 'machine_full', 503, 'temporarily_unavailable'],
  ] as const)(
    'is refused at once with that reason, not session_locked, when %s',
    async (_why, wait, status, code) => {
      uninstallRunRecord();
      installRecord(wait);

      const res = await request(testServer)
        .post(`/api/sessions/${SESSION_ID}/command-intents/compact`)
        .set('X-Client-Id', 'web-window-1');

      expect(res.status).toBe(status);
      expect(res.body.code).toBe(code);
      // Taken back before the answer went out: nothing runs it later.
      const [run] = getRunRecord()!.store.listForChat(SESSION_ID);
      expect(run?.status).toBe('cancelled');
      expect(fakeRuntime.executeCommandIntent).not.toHaveBeenCalled();
    }
  );
});
