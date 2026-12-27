/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { UserConfigSchema } from '@dorkos/shared/config-schema';
vi.mock('../../services/core/auth/session-gate.js', async (original) => ({
  ...(await original<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));
vi.mock('../../services/core/auth/install-owner.js', () => ({
  isInstallOwner: (user: { userId: string } | undefined) => user?.userId === 'owner',
}));
vi.mock('../../startup/computers.js', () => ({
  getComputerService: () => undefined,
  computerSetupFailed: () => false,
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(), set: vi.fn() },
}));
const owner = vi.hoisted(() => ({ exists: true }));
vi.mock('../../services/core/auth/index.js', async (original) => ({
  ...(await original<typeof import('../../services/core/auth/index.js')>()),
  hasAnyUser: () => owner.exists,
  readOwnerAccount: () => (owner.exists ? { id: 'owner', name: 'Owner' } : null),
}));
import { noopLogger } from '@dorkos/shared/logger';
import { configManager } from '../../services/core/config-manager.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import {
  createComputerRoutes,
  mountComputerRoutes,
  withComputerPrecheck,
  type ComputerRoutesService,
} from '../computers.js';
import { Hono } from 'hono';
import { setComputerPort } from '../../services/core/runtime-doors/agent-computer-port.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { computerDoorDomain } from '../../services/core/runtime-doors/agent-computer-capabilities.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { ComputerRefusal } from '../../services/computers/computer-service.js';
import { markIngress, type IngressKind } from '../../services/core/remote/ingress-mark.js';
import { env } from '../../env.js';
const status = {
  id: 'local' as const,
  name: 'Agent computer',
  supported: true,
  phase: 'ready' as const,
  generation: 1,
  ready: true,
};
const service: ComputerRoutesService = {
  status: vi.fn(async () => status),
  create: vi.fn(async () => status),
  start: vi.fn(async () => status),
  stop: vi.fn(async () => status),
  signIn: vi.fn(async () => status),
  session: vi.fn(async () => ({ id: 'session', cwd: '/anchor', runtime: 'computer-local' })),
  frame: vi.fn(async () => ({
    dataUrl: 'data:image/png;base64,YQ==',
    width: 1280,
    height: 800,
    generation: 1,
  })),
  acquire: vi.fn(async () => ({ leaseId: 'lease', generation: 1 })),
  release: vi.fn(async () => {}),
  input: vi.fn(async () => {}),
};
/** The port the doors reach the fake computer through, as `mountComputerRoutes` hands it over. */
function mountFakeComputer(): void {
  mountComputerRoutes(new Hono<ApiEnv>(), service);
}
/** The computer's doors as `http/hono-api.ts` mounts them, then the guard on their group. */
function computerGroups(): MountedGroup[] {
  mountFakeComputer();
  const registry = composeRegistry([computerDoorDomain], { logger: noopLogger });
  const ports = withComputerPrecheck({});
  const { capabilities } = computerDoorDomain;
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities, ports }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry, ports) },
    { path: '/api/computers', routes: createComputerRoutes() },
  ];
}
const server = listeningServer(
  honoGroupListener(computerGroups(), {
    before: async (c, next) => {
      const kind = c.req.header('x-fixture-user');
      if (kind)
        c.set('user', {
          userId: kind === 'member' ? 'member' : 'owner',
          credential: kind === 'api-key' ? 'api-key' : 'cookie',
          ...(kind === 'api-key' && { credentialId: 'key-1' }),
        });
      await next();
    },
  })
);
beforeEach(() => {
  vi.clearAllMocks();
  owner.exists = true;
  const config = UserConfigSchema.parse({ version: 1 });
  config.auth.enabled = true;
  vi.mocked(configManager.get).mockImplementation((key) => config[key] as never);
});
const ownerHeaders = { 'x-fixture-user': 'owner', 'X-Client-Id': 'web-tab-a' };
describe('computer owner routes', () => {
  it('refuses absent users, API keys, non-owners and presented agent identity', async () => {
    for (const headers of [
      {},
      { 'x-fixture-user': 'api-key' },
      { 'x-fixture-user': 'member' },
      { ...ownerHeaders, 'X-DorkOS-Agent': 'unresolved-agent' },
    ]) {
      const response = await request(server).post('/api/computers').set(headers);
      expect(response.status).toBe(403);
      expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
      expect(['person_only', 'owner_only']).toContain(response.body.code);
    }
    expect(service.create).not.toHaveBeenCalled();
  });
  it('requires a bounded client identity and keys control by proven user plus window', async () => {
    expect(
      (await request(server).post('/api/computers/control').set({ 'x-fixture-user': 'owner' }))
        .status
    ).toBe(400);
    const response = await request(server).post('/api/computers/control').set(ownerHeaders);
    expect(response.body).not.toHaveProperty('code', 'not-a-person');
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(service.acquire).toHaveBeenCalledWith(JSON.stringify(['owner', 'web-tab-a']));
  });
  it('rejects malformed or extra input before delivering it', async () => {
    const response = await request(server).post('/api/computers/input').set(ownerHeaders).send({
      kind: 'pointer',
      action: 'down',
      x: 1,
      y: 2,
      button: 0,
      leaseId: 'lease',
      generation: 1,
      url: 'http://host',
    });
    expect(response.status).toBe(400);
    expect(service.input).not.toHaveBeenCalled();
    expect(
      (await request(server).delete('/api/computers/control').set(ownerHeaders).send({})).status
    ).toBe(400);
  });
  it('delivers admitted input with user-window authority and hides private diagnostics', async () => {
    const input = {
      kind: 'pointer',
      action: 'down',
      x: 1,
      y: 2,
      button: 0,
      leaseId: 'lease',
      generation: 1,
    };
    expect(
      (await request(server).post('/api/computers/input').set(ownerHeaders).send(input)).status
    ).toBe(200);
    expect(service.input).toHaveBeenCalledWith(JSON.stringify(['owner', 'web-tab-a']), input);
    vi.mocked(service.input).mockRejectedValueOnce(new Error('private password secret'));
    const failed = await request(server).post('/api/computers/input').set(ownerHeaders).send(input);
    expect(failed.status).toBe(503);
    expect(failed.body).toMatchObject({
      code: 'temporarily_unavailable',
      detail: 'The agent computer isn’t available. Try again.',
    });
    expect(JSON.stringify(failed.body)).not.toContain('secret');
    vi.mocked(service.input).mockRejectedValueOnce(new ComputerRefusal('control-lost'));
    const lost = await request(server).post('/api/computers/input').set(ownerHeaders).send(input);
    expect(lost.status).toBe(409);
    expect(lost.body.code).toBe('computer_control_lost');
  });
  it('refuses a program’s read with login off: a key is never the person (DOR-5313)', async () => {
    const config = UserConfigSchema.parse({ version: 1 });
    config.auth.enabled = false;
    vi.mocked(configManager.get).mockImplementation((key) => config[key] as never);
    const headers = { 'x-fixture-user': 'api-key', 'X-Client-Id': 'web-tab-a' };
    const program = await request(server).get('/api/computers').set(headers);
    expect(program.status).toBe(403);
    expect(program.body.code).toBe('person_only');
    expect(service.status).not.toHaveBeenCalled();
    const app = await request(server).get('/api/computers').set({ 'X-Client-Id': 'web-tab-a' });
    expect(app.status).toBe(200);
  });
  it('reads the state and screen on the mount with the hand routes’ answers (DOR-4978)', async () => {
    const state = await request(server).get('/api/computers').set(ownerHeaders);
    expect(state.status, JSON.stringify(state.body)).toBe(200);
    expect(state.body).toEqual(status);
    const frame = await request(server).get('/api/computers/frame').set(ownerHeaders);
    expect(frame.status, JSON.stringify(frame.body)).toBe(200);
    expect(service.frame).toHaveBeenCalledWith(JSON.stringify(['owner', 'web-tab-a']));
    vi.mocked(service.frame).mockRejectedValueOnce(new ComputerRefusal('not-ready'));
    const notReady = await request(server).get('/api/computers/frame').set(ownerHeaders);
    expect([notReady.status, notReady.body.code, notReady.body.detail]).toEqual([
      503,
      'temporarily_unavailable',
      'The agent computer isn’t ready yet. Try again soon.',
    ]);
  });
  // Gap E: the window is a request fact the mount reads on both doors, after the owner bar.
  it.each([
    ['GET', '/api/computers'],
    ['GET', '/api/computers/frame'],
    ['POST', '/api/capabilities/computers.get_status/invoke'],
    ['POST', '/api/capabilities/computers.get_frame/invoke'],
  ])('%s %s: the owner first, then the window, in the hand guard’s words', async (method, url) => {
    const send = (headers: Record<string, string>) =>
      method === 'GET'
        ? request(server).get(url).set(headers)
        : request(server).post(url).set(headers).send({});
    const stranger = await send({ 'x-fixture-user': 'member' });
    expect([stranger.status, stranger.body.code, stranger.body.detail]).toEqual([
      403,
      'owner_only',
      'Only the owner can use this computer.',
    ]);
    for (const window of [undefined, '', 'has space', 'x'.repeat(129)]) {
      const headers: Record<string, string> = { 'x-fixture-user': 'owner' };
      if (window !== undefined) headers['X-Client-Id'] = window;
      const refused = await send(headers);
      expect([refused.status, refused.body.code, refused.body.detail]).toEqual([
        400,
        'invalid_request',
        'Open this from the DorkOS app.',
      ]);
    }
    // A body field is never the window.
    if (method === 'POST') {
      const body = await request(server)
        .post(url)
        .set({ 'x-fixture-user': 'owner' })
        .send({ clientId: 'web-tab-a' });
      expect(body.status).toBe(400);
    }
    expect(service.status).not.toHaveBeenCalled();
    expect(service.frame).not.toHaveBeenCalled();
    const ok = await send(ownerHeaders);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
  it('answers the bare /api 404 on both doors where no computer is mounted', async () => {
    setComputerPort(undefined);
    try {
      for (const call of [
        request(server).get('/api/computers').set(ownerHeaders),
        request(server).post('/api/capabilities/computers.get_frame/invoke').set(ownerHeaders),
      ]) {
        const response = await call;
        expect([response.status, response.body.code]).toEqual([404, 'not_found']);
      }
    } finally {
      mountFakeComputer();
    }
  });
  // Security's condition 1 (DOR-4978): the owner comes from the signed-in session only; a
  // program's key, carried over or not, is `person_only` on every write, REST and /invoke alike.
  it.each([
    ['POST', '/api/computers', 'computers.create'],
    ['PUT', '/api/computers/running', 'computers.start'],
    ['DELETE', '/api/computers/running', 'computers.stop'],
    ['POST', '/api/computers/sign-in-window', 'computers.open_sign_in_window'],
    ['POST', '/api/computers/sessions', 'computers.start_chat'],
    ['POST', '/api/computers/control', 'computers.take_control'],
    ['DELETE', '/api/computers/control', 'computers.return_control'],
    ['POST', '/api/computers/input', 'computers.send_input'],
  ])('%s %s refuses a program key with login on or off', async (method, url, id) => {
    for (const login of [true, false]) {
      const config = UserConfigSchema.parse({ version: 1 });
      config.auth.enabled = login;
      vi.mocked(configManager.get).mockImplementation((key) => config[key] as never);
      const headers = { 'x-fixture-user': 'api-key', 'X-Client-Id': 'web-tab-a' };
      const rest = request(server)[method.toLowerCase() as 'post'](url).set(headers).send({});
      const invoke = request(server).post(`/api/capabilities/${id}/invoke`).set(headers).send({});
      for (const response of [await rest, await invoke]) {
        expect([response.status, response.body.code, response.body.detail]).toEqual([
          403,
          'person_only',
          'Only the owner can use this computer.',
        ]);
      }
    }
    for (const call of Object.values(service)) expect(call).not.toHaveBeenCalled();
  });
  it('keeps the hand route’s own sentence and issues for a bad desktop action', async () => {
    const response = await request(server)
      .post('/api/computers/input')
      .set(ownerHeaders)
      .send({ kind: 'pointer' });
    expect([response.status, response.body.code, response.body.detail]).toEqual([
      400,
      'invalid_request',
      'That isn’t a desktop action.',
    ]);
    expect(response.body.issues).toBeDefined();
  });
  // Returning control: the hand route's order (the owner, the window, then the body), its words,
  // and the same answers when the action is run by id.
  describe.each([
    ['REST path', '/api/computers/control', 'delete'],
    ['/invoke', '/api/capabilities/computers.return_control/invoke', 'post'],
  ] as const)('returning control on the %s', (_door, url, method) => {
    const send = (headers: Record<string, string>, body: object = { leaseId: 'lease' }) =>
      request(server)[method](url).set(headers).send(body);
    const says = (response: { status: number; body: { code?: string; detail?: string } }) => [
      response.status,
      response.body.code,
      response.body.detail,
    ];

    it('returns the lease as the signed-in owner in this window', async () => {
      const response = await send(ownerHeaders);
      expect([response.status, response.body]).toEqual([200, { ok: true }]);
      expect(service.release).toHaveBeenCalledExactlyOnceWith(
        JSON.stringify(['owner', 'web-tab-a']),
        'lease'
      );
    });

    it('refuses an agent and another member before the window and the body', async () => {
      const sentence = 'Only the owner can use this computer.';
      expect(says(await send({ 'x-fixture-user': 'member' }, {}))).toEqual([
        403,
        'owner_only',
        sentence,
      ]);
      expect(says(await send({ ...ownerHeaders, 'X-DorkOS-Agent': 'unresolved-agent' }))).toEqual([
        403,
        'person_only',
        sentence,
      ]);
      expect(service.release).not.toHaveBeenCalled();
    });

    it('asks for the window before the body, then for the lease alone', async () => {
      expect(says(await send({ 'x-fixture-user': 'owner' }, {}))).toEqual([
        400,
        'invalid_request',
        'Open this from the DorkOS app.',
      ]);
      for (const body of [{}, { leaseId: '' }, { leaseId: 'lease', url: 'http://host' }]) {
        const response = await send(ownerHeaders, body);
        expect(says(response)).toEqual([
          400,
          'invalid_request',
          'Send the control lease to return.',
        ]);
        expect(response.body.issues).toBeDefined();
      }
      expect(service.release).not.toHaveBeenCalled();
    });

    it('answers a lost lease in its own words, and any other failure as unavailable', async () => {
      vi.mocked(service.release).mockRejectedValueOnce(new ComputerRefusal('control-lost'));
      expect(says(await send(ownerHeaders))).toEqual([
        409,
        'computer_control_lost',
        'Another window took control. Take control again.',
      ]);
      vi.mocked(service.release).mockRejectedValueOnce(new Error('private password secret'));
      const failed = await send(ownerHeaders);
      expect(says(failed)).toEqual([
        503,
        'temporarily_unavailable',
        'The agent computer isn’t available. Try again.',
      ]);
      expect(JSON.stringify(failed.body)).not.toContain('secret');
    });
  });
  // Security's condition 2 (DOR-4978): control taken and returned, and a lease's first action,
  // each leave a row naming the computer; never a keystroke's content, never one per keystroke.
  it('records control and a lease’s first action, never what was typed', async () => {
    const db = createTestDb();
    const log = new AuditLog(db);
    initAuditTrail({
      log,
      accounts: new AccountIds({ db, installId: 'test', readOwnerAccount: () => null }),
    });
    try {
      await request(server).post('/api/computers/control').set(ownerHeaders).expect(200);
      const typed = { kind: 'text', text: 'private words', leaseId: 'lease', generation: 1 };
      for (let i = 0; i < 3; i += 1) {
        await request(server)
          .post('/api/computers/input')
          .set(ownerHeaders)
          .send(typed)
          .expect(200);
      }
      await request(server)
        .delete('/api/computers/control')
        .set(ownerHeaders)
        .send({ leaseId: 'lease' })
        .expect(200);
      const rows = (action: string) => log.query({ action, limit: 10 }, { kind: 'owner' }).events;
      const computer = { type: 'computer', id: 'local' };
      expect(rows('computers.control_taken')).toMatchObject([{ outcome: 'ok', target: computer }]);
      expect(rows('computers.input_started')).toMatchObject([{ outcome: 'ok', target: computer }]);
      expect(rows('computers.control_returned')).toMatchObject([
        { outcome: 'ok', target: computer },
      ]);
      const all = log.query({ limit: 100 }, { kind: 'owner' }).events;
      expect(JSON.stringify(all)).not.toContain('private words');
    } finally {
      resetAuditTrail();
    }
  });
  it('validates closed public DTOs and never serializes an accidental credential', async () => {
    vi.mocked(service.status).mockResolvedValueOnce({
      ...status,
      ...{ desktopPassword: 'private-credential' },
    });
    const response = await request(server).get('/api/computers').set(ownerHeaders);
    expect(response.status).toBe(503);
    expect(JSON.stringify(response.body)).not.toContain('private-credential');
  });
});

// Why the network-level census keeps these writes (DOR-4978): the route's own
// owner bar asks every network path for the owner's session, login on or off.
describe('computer routes from the network', () => {
  const networkServer = listeningServer(
    honoGroupListener(computerGroups(), {
      before: async (c, next) => {
        const incoming = c.env.incoming;
        const via = c.req.header('x-fixture-via') as IngressKind | undefined;
        if (via) markIngress(incoming, via);
        // The TCP peer, set on every request so a reused socket keeps no old one.
        const peer = c.req.header('x-fixture-peer') ?? '127.0.0.1';
        Object.defineProperty(incoming.socket, 'remoteAddress', {
          value: peer,
          configurable: true,
        });
        if (c.req.header('x-fixture-user'))
          c.set('user', { userId: 'owner', credential: 'cookie' });
        await next();
      },
    })
  );
  const input = {
    kind: 'pointer',
    action: 'down',
    x: 1,
    y: 2,
    button: 0,
    leaseId: 'l',
    generation: 1,
  };
  const doors = {
    input: () => request(networkServer).post('/api/computers/input').send(input),
    frame: () => request(networkServer).get('/api/computers/frame'),
    release: () => request(networkServer).delete('/api/computers/control').send({ leaseId: 'l' }),
    'release by id': () =>
      request(networkServer)
        .post('/api/capabilities/computers.return_control/invoke')
        .send({ leaseId: 'l' }),
  };
  type Door = keyof typeof doors;
  const routes = Object.keys(doors) as Door[];
  const call = (route: Door, headers: Record<string, string>) => doors[route]().set(headers);
  const reached = (route: Door) => service[route === 'release by id' ? 'release' : route];
  beforeEach(() => {
    // Login off at this computer: only the network path asks for the session.
    const config = UserConfigSchema.parse({ version: 1 });
    vi.mocked(configManager.get).mockImplementation((key) => config[key] as never);
  });
  const cells = (['lan', 'own-tunnel', 'managed'] as const).flatMap((via) =>
    routes.map((route) => ({ via, route }))
  );

  it.each(cells)('$via, no owner session: $route is refused', async ({ via, route }) => {
    const response = await call(route, { 'x-fixture-via': via, 'X-Client-Id': 'web-tab-a' });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('person_only');
    expect(reached(route)).not.toHaveBeenCalled();
  });

  it.each(cells)('$via, owner session: $route gets through', async ({ via, route }) => {
    const response = await call(route, { 'x-fixture-via': via, ...ownerHeaders });
    expect(response.status, JSON.stringify(response.body)).not.toBe(403);
    expect(reached(route)).toHaveBeenCalledOnce();
  });

  it.each(routes)(
    'insecure bind before an owner exists is refused until the owner signs up (%s)',
    async (route) => {
      owner.exists = false;
      const was = env.DORKOS_ALLOW_INSECURE_BIND;
      env.DORKOS_ALLOW_INSECURE_BIND = true;
      try {
        const headers = {
          Host: '192.168.1.5:4242',
          'x-fixture-peer': '172.17.0.1',
          'X-Client-Id': 'web-tab-a',
        };
        const response = await call(route, headers);
        expect(response.status, JSON.stringify(response.body)).toBe(403);
        expect(reached(route)).not.toHaveBeenCalled();
      } finally {
        env.DORKOS_ALLOW_INSECURE_BIND = was;
      }
    }
  );
});
