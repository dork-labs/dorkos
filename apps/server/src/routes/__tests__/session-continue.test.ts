import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
/**
 * The four out-of-usage doors, all capabilities on the mount (DOR-4978), and the
 * limit history beside them (spec `claude-account-ui` §7.1), through the REAL app mount (spec
 * `claude-account-fleet` D9 "Endpoints"): they are mounted at all, a person is
 * the gate, a refusal keeps its status and code, and each body has the shape
 * the UI reads. The decisions behind them are the continue service's, tested
 * in `services/session/fleet/__tests__/continue-service.test.ts`.
 *
 * @vitest-environment node
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { agents, type Db } from '@dorkos/db';
import { BoundaryError, validateBoundaryOrDorkHome } from '../../lib/boundary.js';

vi.mock('../../lib/boundary.js', () => ({
  validateBoundary: vi.fn(async (p: string) => p),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
  getBoundary: vi.fn(() => '/mock/home'),
  initBoundary: vi.fn().mockResolvedValue('/mock/home'),
  isWithinBoundary: vi.fn().mockResolvedValue(true),
  BoundaryError: class BoundaryError extends Error {
    constructor(
      message: string,
      readonly code?: string
    ) {
      super(message);
    }
  },
}));
vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: {
    status: { enabled: false, connected: false, url: null, port: null, startedAt: null },
  },
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));
// Which listener a request came through, for the network case (DOR-3037).
vi.mock('../../services/core/auth/sessions/network-level.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/sessions/network-level.js')>()),
  isFromNetwork: vi.fn(() => false),
}));
vi.mock('../../services/session/fleet/continue-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/session/fleet/continue-service.js')>()),
  continueOptions: vi.fn(),
  continueSession: vi.fn(),
  waitForReset: vi.fn(),
  cancelAutoContinue: vi.fn(),
}));

import { composedListener } from '../../http/__tests__/composed-listener.js';
import { serveProgramKeys } from '../../http/__tests__/program-keys.js';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { continueOptionsDomain } from '../../services/core/runtime-doors/continue-options-capability.js';
import { chatWindowDomain } from '../../services/core/runtime-doors/chat-window-capabilities.js';
import { continueOptionsDeps } from '../../startup/steps/capability-wiring/route-door-deps.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../services/core/agent-identity/agent-identity-service.js';
import {
  ContinueError,
  cancelAutoContinue,
  continueOptions,
  continueSession,
  waitForReset,
} from '../../services/session/fleet/continue-service.js';
import { rejectUnknownModel } from '../session-model-gate.js';
import { isFromNetwork } from '../../services/core/auth/sessions/network-level.js';
import { AccountNotAllowedError } from '../../services/core/usage/account-eligibility.js';
import {
  SessionLimitStore,
  setSessionLimitStore,
} from '../../services/session/fleet/session-limit-store.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';

// Keys here are from before the reach, which keep all chats (spec `send-to-an-agent` §8.5,
// DOR-5325): this file pins each door's own answer to a key.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

const admission = new MainRequestAdmission();
// Where a chat could continue is `sessions.get_continue_options` on the mount, and its limit
// history `sessions.get_limit_history` (DOR-4978).
const testServer = listeningServer(
  composedListener(admission, {
    capabilities: composeRegistry([continueOptionsDomain, chatWindowDomain], {
      logger: noopLogger,
      continueOptionsDeps,
    }),
  })
);

const SESSION = '0e7270c6-5555-4666-8777-888888888888';
const base = `/api/sessions/${SESSION}`;

// The agent callers below act on agent work, so the session read guard
// (`routes/session-read-guard.ts`) lets them through to the rule under test.
beforeEach(() => {
  initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space'] as const)));
});
afterEach(() => {
  resetSessionVisibility();
});

describe('the out-of-usage routes', () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
    runtimeRegistry.setDb(db);
    // The caller gate resolves the person through the rooms domain's owner record.
    setRoomService(createRoomSubsystem({ db }).service);
    vi.mocked(continueOptions).mockReset();
    vi.mocked(continueSession).mockReset();
    vi.mocked(waitForReset).mockReset();
    vi.mocked(cancelAutoContinue).mockReset();
  });

  afterEach(() => {
    resetAgentIdentityService();
  });

  it('serves the continue options', async () => {
    const options = {
      plan: { mode: 'ask' },
      ranking: { accounts: [], recommendedId: null },
      advised: false,
    };
    vi.mocked(continueOptions).mockResolvedValue(options as never);
    const res = await request(testServer).get(`${base}/continue-options`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(options);
    expect(continueOptions).toHaveBeenCalledWith(SESSION);
  });

  it('answers a carry-over with 202 and the new session, handing the model gate to the service', async () => {
    vi.mocked(continueSession).mockResolvedValue({ sessionId: 'new-1' });
    const res = await request(testServer)
      .post(`${base}/continue`)
      .set('X-Client-Id', 'client-9')
      .send({ account: 'spare', model: 'sonnet' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ sessionId: 'new-1' });
    const [id, body, deps] = vi.mocked(continueSession).mock.calls[0]!;
    expect(id).toBe(SESSION);
    expect(body).toEqual({ account: 'spare', model: 'sonnet' });
    expect(deps.clientId).toBe('client-9');
    expect(deps.checkModel).toBe(rejectUnknownModel);
  });

  it('holds the continuing turn to the runtime default when asked from the network', async () => {
    vi.mocked(continueSession).mockResolvedValue({ sessionId: 'new-1' });
    vi.mocked(isFromNetwork).mockReturnValue(true);
    try {
      const res = await request(testServer).post(`${base}/continue`).send({ account: 'spare' });
      expect(res.status).toBe(202);
    } finally {
      vi.mocked(isFromNetwork).mockReturnValue(false);
    }
    expect(vi.mocked(continueSession).mock.calls[0]![2].permissionCeiling).toBe('runtime-default');
  });

  it('holds the continuing turn from the network on /invoke', async () => {
    vi.mocked(continueSession).mockResolvedValue({ sessionId: 'new-1' });
    vi.mocked(isFromNetwork).mockReturnValue(true);
    try {
      const res = await request(testServer)
        .post('/api/capabilities/sessions.continue/invoke')
        .set('X-Client-Id', 'client-9')
        .send({ sessionId: SESSION, request: { account: 'spare' } });
      expect(res.status).toBe(200);
    } finally {
      vi.mocked(isFromNetwork).mockReturnValue(false);
    }
    expect(vi.mocked(continueSession).mock.calls[0]![2]).toMatchObject({
      permissionCeiling: 'runtime-default',
      clientId: 'client-9',
    });
  });

  it('carries no ceiling for a continue asked at this computer', async () => {
    vi.mocked(continueSession).mockResolvedValue({ sessionId: 'new-1' });
    const res = await request(testServer).post(`${base}/continue`).send({ account: 'spare' });
    expect(res.status).toBe(202);
    expect(vi.mocked(continueSession).mock.calls[0]![2].permissionCeiling).toBeUndefined();
  });

  // Continuing onto DorkOS credits spends the account's money, so it asks the
  // install-owner bar too (DOR-2652): a caller holding an approval token is not
  // the person, even with no agent header. Login-on postures over the same
  // bar are in `cloud-owner-bar.test.ts`.
  it('refuses a move onto DorkOS credits by anything but the person', async () => {
    const res = await request(testServer)
      .post(`${base}/continue`)
      .set('x-dorkos-approval', 'approval-token-abc')
      .send({ account: 'dorkos-credits' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      detail: 'Only you can move this chat onto your DorkOS credits, from the DorkOS app.',
      code: 'person_only',
    });
    expect(continueSession).not.toHaveBeenCalled();
  });

  it('lets the person at this computer move onto DorkOS credits', async () => {
    vi.mocked(continueSession).mockResolvedValue({ sessionId: 'new-2' });
    const res = await request(testServer)
      .post(`${base}/continue`)
      .send({ account: 'dorkos-credits' });
    expect(res.status).toBe(202);
    expect(continueSession).toHaveBeenCalled();
  });

  it('answers a claimed session’s continue with 202 and an empty body', async () => {
    vi.mocked(continueSession).mockResolvedValue({});
    const res = await request(testServer).post(`${base}/continue`).send({ account: 'spare' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({});
  });

  it('keeps a refusal’s status, sentence and code', async () => {
    vi.mocked(continueSession).mockRejectedValue(
      new ContinueError(
        409,
        'WAIT_ONLY',
        'This chat did not start here, so it can only wait for the reset.'
      )
    );
    const res = await request(testServer).post(`${base}/continue`).send({ account: 'spare' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      detail: 'This chat did not start here, so it can only wait for the reset.',
      code: 'conflict',
    });

    vi.mocked(waitForReset).mockRejectedValue(
      new ContinueError(
        503,
        'FLOW_UNREACHABLE',
        'Flow could not be reached, so this was not changed.'
      )
    );
    const waited = await request(testServer).post(`${base}/wait`).send({});
    expect(waited.status).toBe(503);
  });

  it('answers an account that may not work in the project with 409 account_not_allowed_here', async () => {
    const project = { root: '/work/client-app', name: 'client-app' };
    vi.mocked(continueSession).mockRejectedValue(
      new AccountNotAllowedError(project, 'work', {
        reason: 'only-projects',
        allowedProjects: [{ root: '/work/other', name: 'other' }],
      })
    );
    const res = await request(testServer).post(`${base}/continue`).send({ account: 'work' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      detail:
        "work can't be used in client-app. It's set to work only in other. Pick another account, or change this in Settings → Runtimes.",
      code: 'account_not_allowed_here',
      projectName: project.name,
      accountId: 'work',
    });
    expect(res.body.project).toBeUndefined();
  });

  it('refuses a malformed body before the service is asked', async () => {
    const res = await request(testServer).post(`${base}/continue`).send({ account: 7 });
    expect(res.status).toBe(400);
    const waited = await request(testServer).post(`${base}/wait`).send({ autoResume: 'yes' });
    expect(waited.status).toBe(400);
    // A body that fails says what failed, and never blames the chat id.
    for (const { body } of [res, waited]) {
      expect(body.issues).toBeDefined();
      expect(body.detail).not.toBe('That chat id isn’t valid.');
    }
    expect(continueSession).not.toHaveBeenCalled();
    expect(waitForReset).not.toHaveBeenCalled();
  });

  it('waits and cancels, answering the new plan', async () => {
    vi.mocked(waitForReset).mockResolvedValue({
      mode: 'waiting',
      resumeAt: null,
      autoResume: true,
    });
    const waited = await request(testServer).post(`${base}/wait`).send({ autoResume: true });
    expect(waited.status).toBe(200);
    expect(waited.body).toEqual({ plan: { mode: 'waiting', resumeAt: null, autoResume: true } });
    expect(waitForReset).toHaveBeenCalledWith(SESSION, { autoResume: true });

    vi.mocked(cancelAutoContinue).mockResolvedValue({ mode: 'ask' });
    const cancelled = await request(testServer).delete(`${base}/continue`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toEqual({ plan: { mode: 'ask' } });
  });

  it('refuses an id that is not a session id', async () => {
    const res = await request(testServer).get('/api/sessions/not-a-session/continue-options');
    expect(res.status).toBe(400);
    // The chat id is checked before the body, as the hand routes did.
    for (const door of ['continue', 'wait']) {
      const bad = await request(testServer)
        .post(`/api/sessions/not-a-session/${door}`)
        .send({ account: 7, autoResume: 'yes' });
      expect(bad.status, door).toBe(400);
      expect(bad.body, door).toMatchObject({
        code: 'invalid_request',
        detail: 'That chat id isn’t valid.',
      });
    }
  });

  it('403s a verified agent on every route', async () => {
    const now = new Date().toISOString();
    db.insert(agents)
      .values({
        id: 'ULID_ANA',
        name: 'ana',
        displayName: 'Ana',
        runtime: 'claude-code',
        projectPath: '/agents/ana',
        behaviorJson: '{"responseMode":"silent"}',
        registeredAt: now,
        updatedAt: now,
      })
      .run();
    const identity = initAgentIdentityService(db);
    const token = await identity.mint({ agentPath: '/agents/ana', displayName: 'Ana' });
    const answers = await Promise.all([
      request(testServer).get(`${base}/continue-options`).set('X-DorkOS-Agent', token),
      request(testServer)
        .post(`${base}/continue`)
        .set('X-DorkOS-Agent', token)
        .send({ account: 'spare' }),
      request(testServer).post(`${base}/wait`).set('X-DorkOS-Agent', token).send({}),
      request(testServer).delete(`${base}/continue`).set('X-DorkOS-Agent', token),
      ...['sessions.continue', 'sessions.wait_for_reset'].map((id) =>
        request(testServer)
          .post(`/api/capabilities/${id}/invoke`)
          .set('X-DorkOS-Agent', token)
          .send({ sessionId: SESSION, request: { account: 'spare' } })
      ),
    ]);
    for (const res of answers) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
    }
    expect(continueSession).not.toHaveBeenCalled();
    expect(waitForReset).not.toHaveBeenCalled();
  });
});

describe('GET /api/sessions/:id/limit-history', () => {
  const HOUR = 60 * 60 * 1000;
  let db: Db;
  let store: SessionLimitStore;
  let clock: Date;

  beforeEach(() => {
    db = createTestDb();
    runtimeRegistry.setDb(db);
    // The route places the session through its runtime, as `/events` does.
    runtimeRegistry.register(new FakeAgentRuntime('claude-code') as never);
    clock = new Date();
    store = new SessionLimitStore(db, () => clock);
    setSessionLimitStore(store);
  });

  afterEach(() => {
    setSessionLimitStore(undefined);
  });

  /** One resolved episode, hit `hoursAgo` hours before now and cleared a minute later. */
  function episode(hoursAgo: number): string {
    const since = new Date(Date.now() - hoursAgo * HOUR);
    store.upsert({
      sessionId: SESSION,
      limit: {
        accountId: 'main',
        window: 'five_hour',
        resetsAt: new Date(since.getTime() + 5 * HOUR).toISOString(),
        since: since.toISOString(),
        plan: { mode: 'ask' },
        scope: 'account',
        state: 'limited',
      },
      scope: 'account',
      accountPath: '/accounts/main',
    });
    clock = new Date(since.getTime() + 60_000);
    store.delete(SESSION);
    return since.toISOString();
  }

  it('serves the last 20 episodes, oldest first, in the wire shape', async () => {
    await runtimeRegistry.persistSessionRuntime(SESSION, 'claude-code', {
      kind: 'interactive',
    } as never);
    const sinces = Array.from({ length: 22 }, (_, i) => episode(100 - i));
    const res = await request(testServer).get(`${base}/limit-history`);
    expect(res.status).toBe(200);
    expect(res.body.entries.map((e: { since: string }) => e.since)).toEqual(sinces.slice(2));
    expect(res.body.entries[0]).toEqual({
      id: expect.any(String),
      sessionId: SESSION,
      since: sinces[2],
      runtime: 'claude-code',
      accountId: 'main',
      window: 'five_hour',
      scope: 'account',
      resetsAt: expect.any(String),
      resolution: 'resumed-early',
      resolvedAt: expect.any(String),
      toSessionId: null,
      toAccountId: null,
      modelFrom: null,
      modelTo: null,
    });
  });

  it('answers an empty list for a known session with no past limits', async () => {
    await runtimeRegistry.saveSessionSettings(SESSION, { model: 'opus' });
    const res = await request(testServer).get(`${base}/limit-history`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ entries: [] });
  });

  it('answers 404 for a session this server does not know', async () => {
    const res = await request(testServer).get(`${base}/limit-history`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('session_not_found');
  });

  it('refuses a session outside the boundary as the other session reads do', async () => {
    await runtimeRegistry.saveSessionSettings(SESSION, { model: 'opus' });
    const outside = () =>
      new BoundaryError('Access denied: path outside directory boundary', 'OUTSIDE_BOUNDARY');
    // The directory the session's runtime places it in…
    vi.mocked(validateBoundaryOrDorkHome).mockRejectedValueOnce(outside());
    const placed = await request(testServer).get(`${base}/limit-history`);
    expect(placed.status).toBe(403);
    expect(placed.body.code).toBe('outside_boundary');
    expect(placed.body.detail).toBe('This chat is outside the allowed directory.');
    // …and one the caller names.
    vi.mocked(validateBoundaryOrDorkHome).mockRejectedValueOnce(outside());
    const named = await request(testServer).get(`${base}/limit-history?cwd=/elsewhere`);
    expect(named.status).toBe(403);
    expect(named.body.code).toBe('outside_boundary');
    expect(validateBoundaryOrDorkHome).toHaveBeenLastCalledWith('/elsewhere');
  });

  it('answers 400 for an invalid id', async () => {
    const res = await request(testServer).get('/api/sessions/not a uuid/limit-history');
    expect(res.status).toBe(400);
  });
});

// Last in the file: a live key needs the real auth store, which it leaves set up.
describe('GET /api/sessions/:id/continue-options and a program key (Security R2)', () => {
  it('refuses a live key before the handler, as the hand route did', async () => {
    const key = { bearer: 'continue-options-key', keyId: 'key-continue', userId: 'user-program' };
    const close = await serveProgramKeys([key]);
    try {
      vi.mocked(continueOptions).mockReset();
      const res = await request(testServer)
        .get(`${base}/continue-options`)
        .set('Authorization', `Bearer ${key.bearer}`);
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        code: 'person_only',
        detail: 'Only a person can do that, not an agent.',
      });
      expect(continueOptions).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });
});
