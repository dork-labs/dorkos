/**
 * A chat turn started from the network runs at the runtime's default at most
 * (DOR-3037): a message, a widget's action, a queued message after a restart
 * or after somebody on the network rewords it. The owner's own sign-in on the
 * network runs as at the desk (DOR-3242), as does an encrypted connection, and
 * signing the sending device out stops it (DOR-3172). That a chat's mode only
 * goes down from there is `chat-settings-door.test.ts`.
 *
 * Driven over the real chat routes, the real dispatcher and a real SQLite
 * queue, against a runtime double whose `sendMessage` options are what the
 * runtime would hold the turn to.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import { FakeAgentRuntime } from '@dorkos/test-utils';

vi.mock('../../lib/boundary.js', () => ({
  validateBoundary: vi.fn(async (p: string) => p),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
  getBoundary: vi.fn(() => '/mock/home'),
  initBoundary: vi.fn().mockResolvedValue('/mock/home'),
  isWithinBoundary: vi.fn().mockResolvedValue(true),
  boundaryRefusal: vi.fn(async () => undefined),
  BoundaryError: class BoundaryError extends Error {
    code = 'OUTSIDE';
  },
}));

let fakeRuntime: FakeAgentRuntime;
const storedMode = vi.hoisted(() => ({ value: null as string | null }));

vi.mock('../../services/core/runtime-registry.js', () => ({
  runtimeRegistry: {
    computerRuntimeForAgentPath: () => undefined,
    getNativeSessionCwd: vi.fn(() => null),
    getDefault: vi.fn(() => fakeRuntime),
    get: vi.fn(() => fakeRuntime),
    getAllCapabilities: vi.fn(() => ({})),
    getDefaultType: vi.fn(() => 'fake'),
    resolveForSession: vi.fn(async () => fakeRuntime),
    resolveForSessionWithOwnership: vi.fn(async () => ({ runtime: fakeRuntime, bound: true })),
    getSessionRuntimeType: vi.fn(async () => 'fake'),
    persistSessionRuntime: vi.fn(async () => {}),
    getSessionSettings: vi.fn(async () =>
      storedMode.value ? { permissionMode: storedMode.value } : null
    ),
    has: vi.fn(() => true),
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
// The install's owner is the account the requests below sign in as.
vi.mock('../../services/core/auth/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/index.js')>()),
  readOwnerAccount: () => ({ id: 'owner' }),
  // The owner allowed this network sign-in to run agents, at the computer (DOR-4744).
  readAuthDb: await (async () => {
    const { allowedNetworkDeviceDb } =
      await import('../../services/core/auth/__tests__/network-allowed-device.js');
    const db = allowedNetworkDeviceDb('owner', 'sign-in-phone');
    return () => db;
  })(),
}));

import request from '@dorkos/test-utils/supertest';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, turnEffects, type Db } from '@dorkos/db';
import { WakeRequestSchema } from '@dorkos/shared/turn-port';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../services/runs/index.js';
import { chatKeyOf } from '../../services/session/turn-port/index.js';
import { turnFacts } from '../../services/session/turn-port/facts.js';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { createSessionRoutes } from '../sessions.js';
import { chatReadRoutes } from './chat-read-routes.js';
import { disposeProjector } from '../../services/session/session-state-projector.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../services/session/message-queue-store.js';
import { resetMessageDispatcher } from '../../services/session/message-dispatcher.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import {
  clampClaudeMode,
  resolveModeDecision,
} from '../../services/runtimes/claude-code/turn-permission.js';
import {
  endSession,
  resetLiveConnectionsForTests,
} from '../../services/core/auth/sessions/live-connections.js';
import { resetSignedInTurnsForTests } from '../../services/core/auth/sessions/signed-in-turns.js';
import { NETWORK_RAISE_REFUSAL } from '../../services/core/auth/sessions/network-raise-guard.js';

const SESSION_ID = '00000000-0000-4000-8000-0000000000e1';
/** The Better Auth sign-in the requests carry. */
const SIGN_IN = 'sign-in-phone';
const target = swappableServer();
let store: MessageQueueStore;

/** The chat routes, reached from the network when the request says so. */
function app() {
  return target.mount(
    honoGroupListener(
      [
        { path: '/api/sessions', routes: createSessionRoutes() },
        { path: '/', routes: chatReadRoutes() },
      ],
      {
        before: async (c, next) => {
          const via = c.req.header('x-test-via');
          if (via === 'lan' || via === 'own-tunnel' || via === 'managed') {
            markIngress(c.env.incoming, via);
          }
          // The desk with no password asked: no sign-in at all. `x-test-signed-in`
          // names whose sign-in the gate verified on the network route; without it,
          // the sign-in carries no route, so the gate vouched for nothing here.
          const signedIn = c.req.header('x-test-signed-in');
          if (c.req.header('x-test-desk') !== '1') {
            c.set('user', {
              userId: signedIn ?? 'owner',
              credential: 'cookie',
              sessionId: SIGN_IN,
              ...(signedIn ? { route: 'lan' as const } : {}),
            });
          }
          await next();
        },
      }
    )
  );
}

/** The options the runtime was handed for the turn that ran `content`. */
function optsFor(content: string) {
  return fakeRuntime.sendMessage.mock.calls.find((call) => call[1] === content)?.[2];
}

/**
 * The turn the one saved widget click asks for: a click is a wake (spec
 * `turns-survive-restarts` §6.3), saved with the level it runs at.
 */
function savedClick() {
  const rows = clicksDb.select().from(turnEffects).where(eq(turnEffects.kind, 'wake_chat')).all();
  expect(rows).toHaveLength(1);
  return WakeRequestSchema.parse(JSON.parse(rows[0]!.payloadJson)).start;
}

/** One turn that ends at once. */
async function* doneTurn(): AsyncGenerator<StreamEvent> {
  yield { type: 'done', data: {} } as StreamEvent;
}

let clicksDb: Db;

beforeEach(() => {
  clicksDb = createTestDb();
  installRunRecord(clicksDb, { epoch: '01BOOTEPOCHNETWRKCLICKS000' });
  store = new MessageQueueStore(createTestDb());
  setMessageQueueStore(store);
  fakeRuntime = new FakeAgentRuntime();
  vi.clearAllMocks();
  storedMode.value = null;
  fakeRuntime.acquireLock.mockReturnValue(true);
  fakeRuntime.isLocked.mockReturnValue(false);
  fakeRuntime.getLockInfo.mockReturnValue(null);
  fakeRuntime.hasSession.mockReturnValue(true);
  fakeRuntime.getInternalSessionId.mockReturnValue(SESSION_ID);
  fakeRuntime.updateSession.mockResolvedValue({ updated: true } as never);
  fakeRuntime.getSession.mockResolvedValue(null);
  initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space'] as const)));
});

afterEach(() => {
  uninstallRunRecord();
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  disposeProjector(SESSION_ID);
  resetSessionVisibility();
});

describe('a message sent from the network', () => {
  it('holds the turn to the runtime default, so a Full autonomy agent asks before Bash', async () => {
    fakeRuntime.withScenarios([doneTurn]);
    const res = await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .set('x-test-via', 'lan')
      .send({ content: 'clean up the build folder' });
    expect(res.status).toBe(202);

    const ceiling = optsFor('clean up the build folder')?.permissionCeiling;
    expect(ceiling).toBe('runtime-default');
    // What Claude Code does with that ceiling on an agent set to Full
    // autonomy: the turn runs at Default, and a shell call raises a card.
    const mode = clampClaudeMode('bypassPermissions', ceiling!);
    expect(mode).toBe('default');
    expect(resolveModeDecision(mode as 'default')).toBe('ask');
  });

  it('holds the turn to the runtime default on /invoke', async () => {
    fakeRuntime.withScenarios([doneTurn]);
    const res = await request(app())
      .post('/api/capabilities/sessions.send_message/invoke')
      .set('x-test-via', 'lan')
      .send({ id: SESSION_ID, content: 'clean up the build folder' });
    expect(res.status).toBe(200);
    expect(optsFor('clean up the build folder')?.permissionCeiling).toBe('runtime-default');
  });

  // Only a sign-in the gate verified on the network route can be the owner's own
  // (DOR-3242); anything less vouches for nobody, so it gets no more than Default.
  it('holds it there when the gate verified no network sign-in', async () => {
    fakeRuntime.withScenarios([doneTurn]);
    await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .set('x-test-via', 'lan')
      .send({ content: 'sent with no network sign-in' });
    const ceiling = optsFor('sent with no network sign-in')?.permissionCeiling;
    expect(clampClaudeMode('bypassPermissions', ceiling!)).toBe('default');
  });

  it('leaves a message sent at this computer at the agent’s own level', async () => {
    fakeRuntime.withScenarios([doneTurn]);
    const res = await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'clean up the build folder' });
    expect(res.status).toBe(202);
    expect(optsFor('clean up the build folder')?.permissionCeiling).toBeUndefined();
  });

  it('holds a widget action from the network to the runtime default', async () => {
    const res = await request(app())
      .post(`/api/sessions/${SESSION_ID}/ui-action`)
      .set('x-test-via', 'lan')
      .send({ actionId: 'approve', label: 'Approve' });
    expect(res.status).toBe(202);
    expect(savedClick()).toMatchObject({ permissionCeiling: 'runtime-default' });
  });

  it('holds a widget action from the network to the runtime default on /invoke', async () => {
    const res = await request(app())
      .post('/api/capabilities/sessions.send_widget_action/invoke')
      .set('x-test-via', 'lan')
      .send({ id: SESSION_ID, click: { actionId: 'approve', label: 'Approve' } });
    expect(res.status).toBe(200);
    expect(savedClick()).toMatchObject({ permissionCeiling: 'runtime-default' });
  });
});

describe("the owner's own sign-in on the network (DOR-3242)", () => {
  /** A request from the owner's phone page on the network. */
  const fromOwner = (req: ReturnType<ReturnType<typeof request>['post']>) =>
    req.set('x-test-via', 'lan').set('x-test-signed-in', 'owner');

  it('runs a message at the agent’s own level, as at the desk: Full asks nothing', async () => {
    fakeRuntime.withScenarios([doneTurn]);
    const res = await fromOwner(request(app()).post(`/api/sessions/${SESSION_ID}/messages`))
      .set('sec-fetch-site', 'same-origin')
      .send({ content: 'clean up the build folder' });
    expect(res.status).toBe(202);
    expect(optsFor('clean up the build folder')?.permissionCeiling).toBeUndefined();
  });

  it('runs a widget action at the agent’s own level', async () => {
    const res = await fromOwner(request(app()).post(`/api/sessions/${SESSION_ID}/ui-action`)).send({
      actionId: 'approve',
      label: 'Approve',
    });
    expect(res.status).toBe(202);
    expect(savedClick()?.permissionCeiling).toBeUndefined();
  });

  it('holds a teammate signed in on the network, as before', async () => {
    fakeRuntime.withScenarios([doneTurn]);
    await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .set('x-test-via', 'lan')
      .set('x-test-signed-in', 'teammate')
      .send({ content: 'from a teammate' });
    expect(optsFor('from a teammate')?.permissionCeiling).toBe('runtime-default');
  });

  // A foreign `Origin` is refused before the route by CORS; a page that sends
  // none is still named by `Sec-Fetch-Site`, and held.
  it('holds a page on another site riding the owner’s cookie', async () => {
    fakeRuntime.withScenarios([doneTurn]);
    await fromOwner(request(app()).post(`/api/sessions/${SESSION_ID}/messages`))
      .set('sec-fetch-site', 'cross-site')
      .send({ content: 'from another page' });
    expect(optsFor('from another page')?.permissionCeiling).toBe('runtime-default');
  });

  it('still refuses a raise of the chat’s mode', async () => {
    storedMode.value = 'default';
    const res = await request(app())
      .patch(`/api/sessions/${SESSION_ID}`)
      .set('x-test-via', 'lan')
      .set('x-test-signed-in', 'owner')
      .send({ permissionMode: 'bypassPermissions' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ detail: NETWORK_RAISE_REFUSAL, code: 'not_from_network' });
  });
});

describe('a message sent over an encrypted connection (DOR-3172)', () => {
  it.each(['own-tunnel', 'managed'] as const)(
    'runs at the agent’s own level over %s, as at the desk: Full asks nothing',
    async (via) => {
      fakeRuntime.withScenarios([doneTurn]);
      const res = await request(app())
        .post(`/api/sessions/${SESSION_ID}/messages`)
        .set('x-test-via', via)
        .send({ content: 'clean up the build folder' });
      expect(res.status).toBe(202);
      const ceiling = optsFor('clean up the build folder')?.permissionCeiling;
      expect(ceiling).toBeUndefined();
      expect(resolveModeDecision('bypassPermissions')).not.toBe('ask');
    }
  );
});

describe('signing out the device that sent it', () => {
  afterEach(() => {
    resetSignedInTurnsForTests();
    resetLiveConnectionsForTests();
  });

  /** A turn that runs until `release` is called. */
  function heldTurn(): { release: () => void; turn: () => AsyncGenerator<StreamEvent> } {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    return {
      release,
      turn: async function* () {
        yield { type: 'text_delta', data: { text: 'working' } } as StreamEvent;
        await gate;
        yield { type: 'done', data: {} } as StreamEvent;
      },
    };
  }

  it('stops the turn its window holds and removes its waiting messages', async () => {
    const held = heldTurn();
    fakeRuntime.withScenarios([held.turn, doneTurn]);
    fakeRuntime.getLockInfo.mockReturnValue({ clientId: 'phone', acquiredAt: 0 });
    fakeRuntime.interruptQuery.mockImplementation(async () => {
      held.release();
      return { outcome: 'interrupted', runtime: 'fake' } as never;
    });
    for (const content of ['a long job', 'queued behind it']) {
      await request(app())
        .post(`/api/sessions/${SESSION_ID}/messages`)
        .set('x-test-via', 'own-tunnel')
        .set('x-client-id', 'phone')
        .send({ content });
    }
    expect(store.list(SESSION_ID).map((row) => row.content)).toContain('queued behind it');
    const runId = getRunRecord()?.store.liveRunOf(chatKeyOf(SESSION_ID))?.id;
    expect(runId).toBeDefined();

    endSession(SIGN_IN);

    await vi.waitFor(() => expect(fakeRuntime.interruptQuery).toHaveBeenCalledWith(SESSION_ID));
    expect(store.list(SESSION_ID)).toEqual([]);
    // Written on the run as the Stop button writes it, so the turn reads stopped (DOR-5015).
    await vi.waitFor(() =>
      expect(getRunRecord()?.store.get(runId!)?.endingDetail.stopRequests).toEqual([
        expect.objectContaining({ via: 'stop' }),
      ])
    );
    expect(turnFacts()?.dispatcher.anyStopAsked(runId!)).toBe(true);
  });

  it('leaves a turn the desk holds, and the desk’s waiting messages, alone', async () => {
    const held = heldTurn();
    fakeRuntime.withScenarios([held.turn, doneTurn, doneTurn]);
    fakeRuntime.getLockInfo.mockReturnValue({ clientId: 'desk', acquiredAt: 0 });
    await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .set('x-client-id', 'desk')
      .set('x-test-desk', '1')
      .send({ content: 'the desk is working' });
    store.enqueue({ sessionId: SESSION_ID, content: 'the desk queued this', clientId: 'desk' });
    await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .set('x-test-via', 'own-tunnel')
      .set('x-client-id', 'phone')
      .send({ content: 'the phone queued this' });
    const runId = getRunRecord()?.store.liveRunOf(chatKeyOf(SESSION_ID))?.id;
    expect(runId).toBeDefined();

    endSession(SIGN_IN);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(fakeRuntime.interruptQuery).not.toHaveBeenCalled();
    expect(getRunRecord()?.store.get(runId!)?.endingDetail.stopRequests ?? []).toEqual([]);
    const left = store.list(SESSION_ID).map((row) => row.content);
    expect(left).toContain('the desk queued this');
    expect(left).not.toContain('the phone queued this');
    held.release();
  });
});

describe('a queued message', () => {
  it('keeps the hold after a restart, read from its row', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fakeRuntime.withScenarios([
      async function* () {
        yield { type: 'text_delta', data: { text: 'working' } } as StreamEvent;
        await gate;
        yield { type: 'done', data: {} } as StreamEvent;
      },
      doneTurn,
      doneTurn,
    ]);
    await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'the turn ahead' });
    // A row a previous process accepted from the network: nothing in memory carries it.
    store.enqueue({
      sessionId: SESSION_ID,
      content: 'sent from the phone before the restart',
      clientId: 'phone',
      heldToDefault: true,
    });
    // Any dispatch adopts it; this one is from this computer.
    await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'typed here after the restart' });
    release();
    await vi.waitFor(() => expect(optsFor('typed here after the restart')).toBeDefined());

    expect(optsFor('sent from the phone before the restart')?.permissionCeiling).toBe(
      'runtime-default'
    );
    expect(optsFor('typed here after the restart')?.permissionCeiling).toBeUndefined();
  });

  it('is held once somebody on the network rewords it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fakeRuntime.withScenarios([
      async function* () {
        yield { type: 'text_delta', data: { text: 'working' } } as StreamEvent;
        await gate;
        yield { type: 'done', data: {} } as StreamEvent;
      },
      doneTurn,
    ]);
    await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'the turn ahead' });
    const queued = await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'typed at this computer' });
    const edited = await request(app())
      .patch(`/api/sessions/${SESSION_ID}/queue/${queued.body.messageId}`)
      .set('x-test-via', 'lan')
      .send({ content: 'reworded from the phone' });
    expect(edited.status).toBe(200);
    expect(store.get(queued.body.messageId)?.heldToDefault).toBe(true);
    release();
    await vi.waitFor(() => expect(optsFor('reworded from the phone')).toBeDefined());
    expect(optsFor('reworded from the phone')?.permissionCeiling).toBe('runtime-default');
  });

  it('is held once somebody on the network rewords it on /invoke', async () => {
    const waiting = store.enqueue({
      sessionId: SESSION_ID,
      content: 'typed at this computer',
      clientId: 'desk',
    });
    const edited = await request(app())
      .post('/api/capabilities/sessions.update_queued_message/invoke')
      .set('x-test-via', 'lan')
      .send({
        id: SESSION_ID,
        messageId: waiting.id,
        change: { content: 'reworded from the phone' },
      });
    expect(edited.status).toBe(200);
    expect(store.get(waiting.id)).toMatchObject({
      content: 'reworded from the phone',
      heldToDefault: true,
    });
  });

  it('is not held when the owner rewords it from the network (DOR-3242)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fakeRuntime.withScenarios([
      async function* () {
        yield { type: 'text_delta', data: { text: 'working' } } as StreamEvent;
        await gate;
        yield { type: 'done', data: {} } as StreamEvent;
      },
      doneTurn,
    ]);
    await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'the turn ahead' });
    const queued = await request(app())
      .post(`/api/sessions/${SESSION_ID}/messages`)
      .send({ content: 'typed at this computer' });
    const edited = await request(app())
      .patch(`/api/sessions/${SESSION_ID}/queue/${queued.body.messageId}`)
      .set('x-test-via', 'lan')
      .set('x-test-signed-in', 'owner')
      .send({ content: 'reworded by the owner' });
    expect(edited.status).toBe(200);
    expect(store.get(queued.body.messageId)?.heldToDefault).not.toBe(true);
    release();
    await vi.waitFor(() => expect(optsFor('reworded by the owner')).toBeDefined());
    expect(optsFor('reworded by the owner')?.permissionCeiling).toBeUndefined();
  });
});
