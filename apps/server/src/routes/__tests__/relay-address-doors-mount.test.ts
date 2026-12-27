/**
 * One mailbox by its whole address, and testing a chat route, on the capability mount (DOR-4978):
 * `relay.read_mailbox`, `relay.remove_mailbox` and `relay.test_binding` answer what their deleted
 * hand routes did, on the REST path and on `/invoke`.
 *
 * The hand routes are rebuilt here word for word
 * (`git show 685c9b08d2:apps/server/src/routes/relay.ts`, `relay-adapters.ts`) over the same bus.
 * Also held here: an address may hold slashes on both doors, and a caller has ten chat route tests
 * a minute in all, however they split them between the path and `/invoke`.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono, type MiddlewareHandler } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import { problem, validationProblem } from '@dorkos/http-kit';
import { PROGRAM_LEVELS, type ProgramLevelName } from '@dorkos/shared/program-schemas';
import { InboxQuerySchema } from '@dorkos/shared/relay-schemas';
import request, { type Test } from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import type { ApiEnv } from '../../http/api-chain.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { honoRateLimit } from '../../http/rate-limiter.js';
import { readQuery } from '../../http/request-query.js';
import { logger } from '../../lib/logger.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { RELAY_BUS_DOMAINS } from '../../services/relay/bus-doors/relay-bus-capabilities.js';
import {
  BINDING_NOT_FOUND,
  BINDINGS_STARTING,
} from '../../services/relay/setup-reads/relay-setup-words.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { withRelayPrechecks } from '../relay-prechecks.js';

// The `/api` chain reads config (login, the host allowlist): a fresh install's own.
let home: string;
beforeAll(() => {
  home = mkdtempSync(path.join(tmpdir(), 'relay-address-doors-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const target = swappableServer();

/** The mailboxes there are: a dotted address, one with slashes, and one that breaks when read. */
const DOTTED = 'relay.agent.scout';
const SLASHED = 'relay.agent./made-up/project/inbox/scout';
const BROKEN = 'relay.agent.broken';

/** A bus over those mailboxes; reading answers the query it was asked with. */
function bus() {
  const mailboxes = new Set([DOTTED, SLASHED, BROKEN]);
  return {
    readInbox: vi.fn(async (subject: string, query: { status?: string; limit?: number }) => {
      if (!mailboxes.has(subject)) {
        throw Object.assign(new Error('gone'), { code: 'ENDPOINT_NOT_FOUND' });
      }
      if (subject === BROKEN) throw new Error('a path only this computer holds');
      return {
        messages: [
          {
            id: `${query.status}-${query.limit}`,
            subject,
            endpointHash: 'h1',
            status: 'pending' as const,
            createdAt: '2026-01-01T00:00:00.000Z',
            expiresAt: null,
            payload: { hi: 1 },
          },
        ],
      };
    }),
    unregisterEndpoint: vi.fn(async (subject: string) => {
      if (subject === BROKEN) throw new TypeError('a path only this computer holds');
      return mailboxes.has(subject);
    }),
  };
}

/** The chat routes there are, by what testing one meets. */
const ROUTES: Record<string, { id: string; enabled?: boolean }> = {
  good: { id: 'good' },
  paused: { id: 'paused', enabled: false },
  breaks: { id: 'breaks' },
};
/** A chat-connection manager over those routes; without a store, routes are still starting. */
const manager = (starting: { store?: boolean; router?: boolean } = {}) => ({
  getBindingStore: () => (starting.store ? undefined : { getById: (id: string) => ROUTES[id] }),
  getBindingRouter: () =>
    starting.router
      ? undefined
      : {
          testBinding: (id: string) => {
            if (id === 'breaks') throw new Error('a path only this computer holds');
            return {
              ok: true,
              resolved: true,
              latencyMs: 3,
              wouldDeliverTo: 'scout',
              details: 'Routing succeeded. No agent was invoked.',
              internal: 'never answered',
            };
          },
        },
});

/** The three deleted hand routes, as they were. */
function deletedHandRoutes(
  relayCore: ReturnType<typeof bus>,
  adapterManager: ReturnType<typeof manager>
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.get('/endpoints/:subject{.+}/inbox', async (c) => {
    const result = InboxQuerySchema.safeParse(readQuery(c));
    if (!result.success) return validationProblem(c, result.error);
    try {
      return c.json(await relayCore.readInbox(c.req.param('subject'), result.data));
    } catch (err) {
      if ((err as Error & { code?: string })?.code === 'ENDPOINT_NOT_FOUND') {
        return problem(c, 'not_found', { detail: 'That address has no mailbox.' });
      }
      return problem(c, 'internal_error', { detail: 'Couldn’t read that inbox. Try again.' });
    }
  });
  router.delete('/endpoints/:subject{.+}', async (c) => {
    const removed = await relayCore.unregisterEndpoint(c.req.param('subject'));
    if (!removed) return problem(c, 'not_found', { detail: 'That address has no mailbox.' });
    return c.json({ success: true });
  });
  const limiter = honoRateLimit({
    windowMs: 60_000,
    limit: 10,
    headers: 'standard',
    message: {},
    onLimited: (c) =>
      problem(c, 'rate_limited', { detail: 'Too many tests. Wait a minute, then try again.' }),
  });
  router.post('/bindings/:id/tests', limiter, (c) => {
    const starting = { detail: BINDINGS_STARTING };
    const store = adapterManager.getBindingStore();
    if (!store) return problem(c, 'temporarily_unavailable', starting);
    const binding = store.getById(c.req.param('id'));
    if (!binding) return problem(c, 'not_found', { detail: BINDING_NOT_FOUND });
    if (binding.enabled === false) {
      return problem(c, 'chat_route_paused', {
        detail: 'This chat route is paused. Resume it to run a test.',
      });
    }
    const chatRouter = adapterManager.getBindingRouter();
    if (!chatRouter) return problem(c, 'temporarily_unavailable', starting);
    try {
      const { ok, resolved, latencyMs, wouldDeliverTo, details } = chatRouter.testBinding(
        binding.id
      );
      return c.json({ ok, resolved, latencyMs, wouldDeliverTo, reason: undefined, details });
    } catch {
      return problem(c, 'internal_error', { detail: 'Couldn’t test that chat route. Try again.' });
    }
  });
  return router;
}

/** An agent whose access was turned off. */
const REVOKED: AgentIdentity = {
  agentPath: '/agents/made-up',
  displayName: 'Ana',
  createdAt: '2026-01-01T00:00:00.000Z',
  inactive: 'revoked',
};

/** Serve the mount, `/invoke` and the hand routes over one bus, to the agent or key named, if any. */
function serve(
  relayCore = bus(),
  adapterManager = manager(),
  relayRuns = true,
  caller: { agent?: AgentIdentity; keyId?: string } = {}
) {
  const registry = composeRegistry([...RELAY_BUS_DOMAINS], {
    logger: noopLogger,
    relayBusDeps: { relayCore },
    relayConnectionDoorDeps: { adapterManager },
  } as never);
  const ports = withRelayPrechecks(undefined, relayRuns ? { relay: { adapterManager } } : {});
  const before: MiddlewareHandler<ApiEnv> = async (c, next) => {
    if (caller.agent) c.set('agentIdentity', caller.agent);
    if (caller.keyId) c.set('user', keyUser(caller.keyId));
    await next();
  };
  target.mount(
    honoGroupListener(
      [
        {
          path: '/',
          routes: createCapabilityHttpRoutes({
            registry: () => registry,
            capabilities: RELAY_BUS_DOMAINS.flatMap((domain) => domain.capabilities),
            ports,
          }),
        },
        { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry, ports) },
        { path: '/api/twin', routes: deletedHandRoutes(relayCore, adapterManager) },
      ],
      { before }
    )
  );
  return relayCore;
}
beforeEach(() => void serve());

/** What a door answered: status, body, and what is left of a caller's tests. */
async function answerOf(call: Test) {
  const res = await call;
  return { status: res.status, body: res.body, left: res.headers['ratelimit-remaining'] };
}
type Method = 'get' | 'post' | 'delete';
const rest = (method: Method, path: string) =>
  answerOf(request(target.server)[method](`/api/relay${path}`));
const hand = (method: Method, path: string) =>
  answerOf(request(target.server)[method](`/api/twin${path}`));
const invoke = (id: string, input: object) =>
  answerOf(request(target.server).post(`/api/capabilities/${id}/invoke`).send(input));

describe('one mailbox by its whole address', () => {
  it.each([
    [DOTTED, '', {}, 200],
    [DOTTED, '?status=failed&limit=5', { status: 'failed', limit: 5 }, 200],
    [DOTTED, '?status=nonsense', { status: 'nonsense' }, 400],
    [SLASHED, '', {}, 200],
    ['relay.agent.nobody', '', {}, 404],
    [BROKEN, '', {}, 500],
  ])('reads %s%s as the hand route did, on both doors', async (subject, query, input, status) => {
    const url = `/endpoints/${subject}/inbox${query}`;
    const was = await hand('get', url);
    expect(was.status).toBe(status);
    expect(await rest('get', url)).toEqual(was);
    const byId = await invoke('relay.read_mailbox', { subject, ...input });
    if (status === 400) expect(byId.status).toBe(400);
    else expect(byId).toEqual(was);
    expect(JSON.stringify([was, byId])).not.toContain('a path only this computer holds');
  });

  it.each([
    [DOTTED, 200],
    [SLASHED, 200],
    ['relay.agent.nobody', 404],
    [BROKEN, 500],
  ])('removes %s as the hand route did, on both doors', async (subject, status) => {
    const relayCore = serve();
    const was = await hand('delete', `/endpoints/${subject}`);
    expect(was.status).toBe(status);
    expect(await rest('delete', `/endpoints/${subject}`)).toEqual(was);
    expect(await invoke('relay.remove_mailbox', { subject })).toEqual(was);
    // The whole address, slashes and all, on every door.
    expect(relayCore.unregisterEndpoint.mock.calls).toEqual([[subject], [subject], [subject]]);
  });

  it('logs a removal that broke by its capability and error class, on both doors', async () => {
    const levels = ['debug', 'info', 'warn', 'error'] as const;
    const spies = levels.map((level) => vi.spyOn(logger, level));
    try {
      const answers = [
        await rest('delete', `/endpoints/${BROKEN}`),
        await invoke('relay.remove_mailbox', { subject: BROKEN }),
      ];
      expect(answers.map((answer) => [answer.status, answer.body.detail])).toEqual(
        Array(2).fill([500, 'DorkOS hit an error. It’s in the server log.'])
      );
      const failures = spies[3]!.mock.calls.filter(([line]) => String(line).startsWith('[relay]'));
      expect(failures).toEqual(
        Array(2).fill([
          '[relay] removing a mailbox failed',
          { capability: 'relay.remove_mailbox', error: 'TypeError' },
        ])
      );
      const lines = spies.flatMap((spy) => spy.mock.calls);
      expect(inspect(lines, { depth: 8 })).not.toContain('a path only this computer holds');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe('testing a chat route', () => {
  it.each([
    ['good', {}, 200],
    ['nobody', {}, 404],
    ['paused', {}, 409],
    ['breaks', {}, 500],
    ['good', { store: true }, 503],
    ['good', { router: true }, 503],
  ])('%s, starting %o, answers as the hand route did', async (id, starting, status) => {
    serve(bus(), manager(starting));
    const was = await hand('post', `/bindings/${id}/tests`);
    expect(was.status).toBe(status);
    expect(await rest('post', `/bindings/${id}/tests`)).toEqual(was);
    const byId = await invoke('relay.test_binding', { id });
    expect([byId.status, byId.body]).toEqual([was.status, was.body]);
  });

  it('counts a caller’s tests once for the path and `/invoke`, refused ones too', async () => {
    for (let at = 0; at < 5; at++) {
      await rest('post', '/bindings/nobody/tests');
      await invoke('relay.test_binding', { id: 'good' });
      await hand('post', '/bindings/nobody/tests');
      await hand('post', '/bindings/good/tests');
    }
    const was = await hand('post', '/bindings/good/tests');
    expect([was.status, was.body.code, was.body.detail]).toEqual([
      429,
      'rate_limited',
      'Too many tests. Wait a minute, then try again.',
    ]);
    expect(await rest('post', '/bindings/good/tests')).toEqual(was);
    const byId = await invoke('relay.test_binding', { id: 'good' });
    expect([byId.status, byId.body]).toEqual([429, was.body]);
  });
});

it('refuses an agent whose access was turned off every write, and runs none', async () => {
  const testBinding = vi.fn();
  const adapterManager = { ...manager(), getBindingRouter: () => ({ testBinding }) };
  const relayCore = serve(bus(), adapterManager as never, true, { agent: REVOKED });
  for (const answer of [
    await rest('delete', `/endpoints/${DOTTED}`),
    await invoke('relay.remove_mailbox', { subject: DOTTED }),
    await rest('post', '/bindings/good/tests'),
    await invoke('relay.test_binding', { id: 'good' }),
  ]) {
    expect(answer).toMatchObject({ status: 403, body: { code: 'forbidden', approvable: false } });
  }
  expect(relayCore.unregisterEndpoint).not.toHaveBeenCalled();
  expect(testBinding).not.toHaveBeenCalled();
  // The control: with no agent named, the same test runs.
  serve(bus(), adapterManager as never);
  await rest('post', '/bindings/good/tests');
  expect(testBinding).toHaveBeenCalledOnce();
});

describe('a program’s key testing a chat route', () => {
  const testBinding = vi.fn(() => ({ ok: true, resolved: true, latencyMs: 3 }));
  const asKey = (level: ProgramLevelName, reach: 'own' | 'all', savedKeyId?: string) => {
    const levelJson = JSON.stringify(PROGRAM_LEVELS[level]);
    installPrograms([{ id: 'key-1', row: { reach, levelJson } }], [], savedKeyId);
    const adapterManager = { ...manager(), getBindingRouter: () => ({ testBinding }) };
    return serve(bus(), adapterManager as never, true, { keyId: 'key-1' });
  };
  beforeEach(() => void testBinding.mockClear());
  afterEach(() => installProgramReach(null));

  it.each(['Read only', 'Ask first'] as const)(
    'runs on both doors at %s when it reaches all chats',
    async (level) => {
      const relayCore = asKey(level, 'all');
      expect((await rest('post', '/bindings/good/tests')).status).toBe(200);
      expect((await invoke('relay.test_binding', { id: 'good' })).status).toBe(200);
      expect(testBinding).toHaveBeenCalledTimes(2);
      // The control: the same key is held to its level on a real change.
      expect((await invoke('relay.remove_mailbox', { subject: DOTTED })).status).not.toBe(200);
      expect(relayCore.unregisterEndpoint).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['any key', 'Read only', undefined],
    ['any key', 'Full autonomy', undefined],
    ['the command line’s saved key', 'Full autonomy', 'key-1'],
  ] as const)(
    '%s at %s is refused on both doors when it is limited to its own chats',
    async (_whose, level, savedKeyId) => {
      asKey(level, 'own', savedKeyId);
      for (const answer of [
        await rest('post', '/bindings/good/tests'),
        await invoke('relay.test_binding', { id: 'good' }),
      ]) {
        expect(answer).toMatchObject({ status: 403, body: { code: 'person_only' } });
      }
      expect(testBinding).not.toHaveBeenCalled();
    }
  );
});

it('answers the bare `/api` 404 on both doors while Relay is off', async () => {
  const doors = {
    'relay.read_mailbox': ['get', `/endpoints/${DOTTED}/inbox`, { subject: DOTTED }],
    'relay.remove_mailbox': ['delete', `/endpoints/${DOTTED}`, { subject: DOTTED }],
    'relay.test_binding': ['post', '/bindings/good/tests', { id: 'good' }],
  } as const;
  serve(bus(), manager(), false);
  for (const [id, [method, path, input]] of Object.entries(doors)) {
    for (const answer of [await rest(method, path), await invoke(id, input)]) {
      expect([id, answer.status, answer.body.code]).toEqual([id, 404, 'not_found']);
    }
  }
});
