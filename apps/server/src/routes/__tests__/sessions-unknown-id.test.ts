import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
/**
 * A message to an id nobody started is a 404, never a new session (DOR-2712).
 *
 * `POST /:id/messages` starts a session on first contact, which is how the app
 * opens a chat. Before this, a stale id did the same: a coordinator's follow-up
 * to an id it had been handed started a stranger session on the default
 * runtime in the home folder, and nobody was told. Starting a chat is now said
 * out loud with `create: true`; anything else must name a session that exists.
 *
 * A program's words over the same route, down to what the runtime is handed
 * (spec `send-to-an-agent` D13a, DOR-5325): a send, a send that waits behind a
 * running turn, and a steer each carry the key's level as the turn's bound, and
 * the outside mark unless its owner trusted its words. A program's words wait
 * for a turn within its level that a key started: a steer joins a running turn
 * only then, and never a person's. The launch, the dispatcher, the queue and the
 * turn-level record run for real.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import { FakeAgentRuntime, createMockSession } from '@dorkos/test-utils';

vi.mock('../../lib/boundary.js', () => ({
  // The protected-folder rule finds the home folder through this.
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
/** The registry's turn-level wrapper around the double, for the program cases. */
let seam: AgentRuntime | undefined;
/** Whether the registry reports the session as bound to a runtime. */
let bound = false;

vi.mock('../../services/core/runtime-registry.js', () => ({
  runtimeRegistry: {
    computerRuntimeForAgentPath: () => undefined,
    getNativeSessionCwd: vi.fn(() => null),
    getDefault: vi.fn(() => seam ?? fakeRuntime),
    get: vi.fn(() => seam ?? fakeRuntime),
    getAllCapabilities: vi.fn(() => ({})),
    getDefaultType: vi.fn(() => 'fake'),
    resolveForSession: vi.fn(async () => seam ?? fakeRuntime),
    resolveForSessionWithOwnership: vi.fn(async () => ({ runtime: seam ?? fakeRuntime, bound })),
    getSessionAgentPath: vi.fn(async () => null),
    getSessionRuntimeType: vi.fn(async () => 'fake'),
    persistSessionRuntime: vi.fn(async () => true),
    getSessionSettings: vi.fn(async () => null),
    has: vi.fn(() => true),
  },
  RuntimeNotRegisteredError: class RuntimeNotRegisteredError extends Error {
    constructor(
      public readonly runtime: string,
      public readonly sessionId: string
    ) {
      super(`Session '${sessionId}' is owned by runtime '${runtime}', which is not registered.`);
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

vi.mock('@dorkos/shared/manifest', () => ({ readManifest: vi.fn(async () => null) }));

import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { composedListener, withTurnControls } from '../../http/__tests__/composed-listener.js';
import {
  runtimeRegistry,
  RuntimeNotRegisteredError,
} from '../../services/core/runtime-registry.js';
import { disposeProjector } from '../../services/session/session-state-projector.js';
import { resetMessageDispatcher } from '../../services/session/message-dispatcher.js';
import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import type { MeshCore } from '@dorkos/mesh';
import type { ApiEnv } from '../../http/api-chain.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { createSessionRoutes } from '../sessions.js';
import { mountSessionRoutes } from './chat-read-routes.js';
import { filesRefusal } from '../../lib/program-reach/file-doors.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { programReachGate } from '../../middleware/program-reach-gate.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { recordTurnLevels } from '../../services/core/turn-power/turn-levels.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../services/session/message-queue-store.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import { registerClaudeCodeFacts } from '../../startup/register-claude-code-facts.js';
import {
  sessionAgentFacts,
  setSessionAgentFacts,
} from '../../services/session/turn-port/agent-facts.js';

// What the server's startup registers: unregistered, the protected-path policy refuses every path.
registerClaudeCodeFacts();

/** The program cases' chat folder: one no agent owns, outside DorkOS's own files. */
const FOLDER = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'program-turn-')));
afterAll(() => fs.rmSync(FOLDER, { recursive: true, force: true }));

const admission = new MainRequestAdmission();
const server = listeningServer(composedListener(admission, withTurnControls()));

const SESSION_ID = '00000000-0000-4000-8000-0000000a2712';

beforeEach(() => {
  fakeRuntime = new FakeAgentRuntime();
  vi.clearAllMocks();
  bound = false;
  fakeRuntime.acquireLock.mockReturnValue(true);
  fakeRuntime.isLocked.mockReturnValue(false);
  fakeRuntime.getLockInfo.mockReturnValue(null);
  fakeRuntime.getInternalSessionId.mockReturnValue(undefined);
  fakeRuntime.getSession.mockResolvedValue(null);
  fakeRuntime.withScenarios([async function* () {}]);
});

afterEach(() => {
  resetMessageDispatcher();
  disposeProjector(SESSION_ID);
});

describe('POST /api/sessions/:id/messages — unknown ids (DOR-2712)', () => {
  it('answers 404 for an id nobody started, and starts nothing', async () => {
    const res = await request(server)
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'are you there?' });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('session_not_found');
    expect(runtimeRegistry.persistSessionRuntime).not.toHaveBeenCalled();
    expect(fakeRuntime.sendMessage).not.toHaveBeenCalled();
  });

  it('starts a new session when the caller says so', async () => {
    const res = await request(server)
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'hello', create: true });

    expect(res.status).toBe(202);
    expect(runtimeRegistry.persistSessionRuntime).toHaveBeenCalledOnce();
  });

  it('feeds a session that is bound to a runtime', async () => {
    bound = true;
    const res = await request(server)
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'next' });

    expect(res.status).toBe(202);
  });

  it('feeds a session its runtime can find without a binding', async () => {
    // A transcript from before sessions were bound, or a live session asked
    // for by an older id.
    fakeRuntime.getSession.mockResolvedValue({ id: SESSION_ID } as never);
    const res = await request(server)
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'next' });

    expect(res.status).toBe(202);
  });

  it('feeds a live session asked for by its older id', async () => {
    // A session renamed mid-turn: its binding row moved to the new id, so the
    // old one is unbound, and only the runtime's alias still knows it.
    const CANONICAL = '11111111-1111-4111-8111-00000000a712';
    fakeRuntime.getInternalSessionId.mockReturnValue(CANONICAL);
    fakeRuntime.getSession.mockImplementation(async (_dir, id) =>
      id === CANONICAL ? ({ id: CANONICAL } as never) : null
    );
    const res = await request(server)
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'next' });

    expect(res.status).toBe(202);
  });

  it('says which runtime is missing, not "not found", for a session bound to one this server lacks', async () => {
    const missing = new RuntimeNotRegisteredError('opencode', SESSION_ID);
    vi.mocked(runtimeRegistry.resolveForSessionWithOwnership).mockRejectedValueOnce(missing);
    vi.mocked(runtimeRegistry.resolveForSession).mockRejectedValueOnce(missing);
    const res = await request(server)
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'next' });

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('runtime_not_available');
  });
});

const ACT = { asks: 'when-risky', reach: 'edit' } as const;
const FULL = { asks: 'never', reach: 'everything' } as const;
const PERSON: RequestUser = { userId: 'owner-1', credential: 'cookie' };

const unwiredFacts = sessionAgentFacts();
/** The mode the session is stored at: what a person's turn runs at. */
let storedMode: string;
let releaseTurn: () => void;

/** Post to the chat as `user`, from this computer. */
async function post(body: Record<string, unknown>, user: RequestUser, status = 202) {
  const app = new Hono<ApiEnv>().use('*', async (c, next) => {
    c.set('user', user);
    c.set('body', body);
    await next();
  });
  const meshCore = { listWithPaths: () => [] } as unknown as MeshCore;
  mountSessionRoutes(app, createSessionRoutes({ meshCore }));
  const headers = { 'content-type': 'application/json', host: 'localhost:4242' };
  const res = await app.request(
    `/api/sessions/${SESSION_ID}/messages`,
    { method: 'POST', headers, body: JSON.stringify(body) },
    { incoming: { headers, socket: { remoteAddress: '127.0.0.1' } } } as never
  );
  expect(res.status).toBe(status);
  return (await res.json()) as { outcome?: { applied: string; degradedBecause?: string } };
}

/** What the runtime was handed for the `n`th turn (from 1), once it starts. */
async function turnOpts(n: number): Promise<MessageOpts | undefined> {
  await vi.waitFor(() =>
    expect(fakeRuntime.sendMessage.mock.calls.length).toBeGreaterThanOrEqual(n)
  );
  return fakeRuntime.sendMessage.mock.calls[n - 1]![2];
}

/** A turn that stays open until the case releases it. */
function heldTurn(): () => AsyncGenerator<StreamEvent> {
  const gate = new Promise<void>((resolve) => {
    releaseTurn = resolve;
  });
  return async function* () {
    yield { type: 'text_delta', data: { text: 'working' } } as StreamEvent;
    await gate;
    yield { type: 'done', data: {} } as StreamEvent;
  };
}

async function* quickTurn(): AsyncGenerator<StreamEvent> {
  yield { type: 'done', data: {} } as StreamEvent;
}

describe('a program’s message, as the runtime receives it (DOR-5325)', () => {
  beforeEach(() => {
    setMessageQueueStore(new MessageQueueStore(createTestDb()));
    // Startup's port, as far as the launch reads it here: the chat's folder is no room's files.
    setSessionAgentFacts({ ...unwiredFacts, insideRoomsDir: () => false });
    initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space'] as const)));
    installPrograms([
      { id: 'key-act', row: { reach: 'all', levelJson: JSON.stringify(ACT) } },
      { id: 'key-full', row: { reach: 'all', levelJson: JSON.stringify(FULL) } },
      {
        id: 'key-trusted',
        row: { reach: 'all', levelJson: JSON.stringify(ACT), wordsTrusted: true },
      },
    ]);
    bound = true;
    fakeRuntime.getCapabilities.mockReturnValue({
      ...fakeRuntime.getCapabilities(),
      supportsSteer: true,
    });
    fakeRuntime.acquireLock.mockReturnValue(true);
    fakeRuntime.isLocked.mockReturnValue(false);
    fakeRuntime.getLockInfo.mockReturnValue(null);
    fakeRuntime.hasSession.mockReturnValue(true);
    fakeRuntime.getInternalSessionId.mockReturnValue(SESSION_ID);
    fakeRuntime.getSession.mockResolvedValue(createMockSession({ id: SESSION_ID, cwd: FOLDER }));
    fakeRuntime.getSessionCwd = () => FOLDER;
    storedMode = 'bypassPermissions';
    // The registry's own wrapper, so every turn records the level it ran at.
    seam = recordTurnLevels(fakeRuntime as unknown as AgentRuntime, () => storedMode);
    releaseTurn = () => {};
  });

  afterEach(() => {
    releaseTurn();
    setMessageQueueStore(undefined);
    resetSessionVisibility();
    installProgramReach(null);
    setSessionAgentFacts(undefined);
    seam = undefined;
  });

  it('runs a send at the key’s level, marked as outside words', async () => {
    fakeRuntime.withScenarios([quickTurn]);
    await post({ content: 'status?' }, keyUser('key-act'));
    expect(await turnOpts(1)).toMatchObject({
      permissionCeiling: ACT,
      carriedMarks: { outsider: true },
    });
  });

  it('refuses a new chat in a folder no agent has, and keeps a chat in its own', async () => {
    fakeRuntime.withScenarios([quickTurn]);
    const asked = { content: 'hello', create: true };
    // Its own folder wins over the one named, so naming another changes nothing.
    await post({ ...asked, cwd: '/made-up' }, keyUser('key-act'));
    expect(await turnOpts(1)).toMatchObject({ cwd: FOLDER });
    bound = false;
    const refused = { code: 'forbidden', detail: filesRefusal('folder', 'all').error };
    for (const named of [{ cwd: '/made-up' }, { agentPath: '/made-up' }]) {
      expect(await post({ ...asked, ...named }, keyUser('key-act'), 403)).toMatchObject(refused);
    }
    // In an agent's folder, a name that isn't its full path is judged by where it leads.
    fs.symlinkSync(os.tmpdir(), path.join(FOLDER, 'link'));
    vi.spyOn(process, 'cwd').mockReturnValue(FOLDER);
    const home = (dir: string | undefined) =>
      dir && path.resolve(dir).startsWith(FOLDER)
        ? { kind: 'home', home: FOLDER }
        : { kind: 'none' };
    setSessionAgentFacts({ ...unwiredFacts, home: home as never });
    for (const cwd of ['~/made-up', `${FOLDER}/link/../made-up`, `${FOLDER}/link`]) {
      expect(await post({ ...asked, cwd }, keyUser('key-act'), 403), cwd).toMatchObject(refused);
    }
    vi.mocked(process.cwd).mockRestore();
    expect(fakeRuntime.sendMessage).toHaveBeenCalledOnce();
  });

  it('keeps a trusted key’s steer out of a person’s looser turn, and runs it after at its level', async () => {
    fakeRuntime.withScenarios([heldTurn(), quickTurn]);
    await post({ content: 'long job' }, PERSON);
    await turnOpts(1);

    const steer = await post({ content: 'and this', disposition: 'steer' }, keyUser('key-trusted'));

    expect(steer.outcome).toMatchObject({ applied: 'queue', degradedBecause: 'not-steerable' });
    expect(fakeRuntime.deliverIntoTurn).not.toHaveBeenCalled();
    releaseTurn();
    const opts = await turnOpts(2);
    expect(opts).toMatchObject({ permissionCeiling: ACT });
    expect(opts?.carriedMarks).toBeUndefined();
  });

  it('keeps a marked key’s steer out of a marked turn at a looser level', async () => {
    fakeRuntime.withScenarios([heldTurn(), quickTurn]);
    await post({ content: 'long job' }, keyUser('key-full'));
    expect(await turnOpts(1)).toMatchObject({ carriedMarks: { outsider: true } });

    const steer = await post({ content: 'and this', disposition: 'steer' }, keyUser('key-act'));

    expect(steer.outcome).toMatchObject({ applied: 'queue', degradedBecause: 'not-steerable' });
    expect(fakeRuntime.deliverIntoTurn).not.toHaveBeenCalled();
    releaseTurn();
    expect(await turnOpts(2)).toMatchObject({
      permissionCeiling: ACT,
      carriedMarks: { outsider: true },
    });
  });

  it('queues a trusted key’s steer behind a person’s turn at its own level', async () => {
    storedMode = 'default';
    fakeRuntime.withScenarios([heldTurn(), quickTurn]);
    await post({ content: 'long job' }, PERSON);
    await turnOpts(1);

    const steer = await post({ content: 'and this', disposition: 'steer' }, keyUser('key-trusted'));

    expect(steer.outcome).toMatchObject({ applied: 'queue', degradedBecause: 'not-steerable' });
    expect(fakeRuntime.deliverIntoTurn).not.toHaveBeenCalled();
    releaseTurn();
    expect(await turnOpts(2)).toMatchObject({ permissionCeiling: ACT });
  });

  it('lets a trusted key’s steer join a turn it started, within its level', async () => {
    storedMode = 'default';
    fakeRuntime.withScenarios([heldTurn()]);
    await post({ content: 'long job' }, keyUser('key-trusted'));
    await turnOpts(1);

    const steer = await post({ content: 'and this', disposition: 'steer' }, keyUser('key-trusted'));

    expect(steer.outcome).toMatchObject({ applied: 'steer' });
    expect(fakeRuntime.deliverIntoTurn).toHaveBeenCalledWith(
      SESSION_ID,
      'and this',
      expect.objectContaining({ mode: 'steer' })
    );
  });
});

describe('a chat past a key’s seats (DOR-5325)', () => {
  afterEach(() => installProgramReach(null));

  /** GET a chat's messages as `user`, through the reach gate and the session routes. */
  async function readMessages(user: RequestUser, chatId: string) {
    const app = new Hono<ApiEnv>().use('*', async (c, next) => {
      c.set('user', user);
      await next();
    });
    app.use(programReachGate);
    mountSessionRoutes(
      app,
      createSessionRoutes({ meshCore: { listWithPaths: () => [] } as never })
    );
    const headers = { host: 'localhost:4242' };
    const res = await app.request(`/api/sessions/${chatId}/messages`, { method: 'GET', headers }, {
      incoming: { headers, socket: { remoteAddress: '127.0.0.1' } },
    } as never);
    return { status: res.status, body: await res.json() };
  }

  it('answers a chat it holds no seat in exactly as one that does not exist', async () => {
    installPrograms([{ id: 'key-own', row: { reach: 'own' } }]);
    // The chat exists: its runtime has it.
    fakeRuntime.getSession.mockImplementation(async (_dir, id) =>
      id === SESSION_ID ? createMockSession({ id: SESSION_ID }) : null
    );
    const unseated = await readMessages(keyUser('key-own'), SESSION_ID);
    const missing = await readMessages(keyUser('key-own'), '00000000-0000-4000-8000-00000000dead');
    expect(unseated.status).toBe(404);
    expect(unseated).toEqual(missing);
  });
});
