/**
 * Security's #3401 M1 (DOR-3234): test, add and save hand a connection a person's
 * `env:`/`keychain:` setting, which approves it (add, save) or resolves it (test).
 * From the owner's cookie alone that would unpause a paused connection with no
 * password, so each is held for "Confirm it's you" as Confirm this setting is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ ownerId: 'user_owner' as string | null, notTheOwner: false }));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: vi.fn((key: string) => (key === 'auth' ? { enabled: false } : undefined)),
    set: vi.fn(),
    onChange: vi.fn(() => () => undefined),
  },
}));
vi.mock('../../services/core/auth/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/index.js')>()),
  readOwnerAccount: () => (state.ownerId ? { id: state.ownerId } : null),
  hasAnyUser: () => state.ownerId !== null,
}));
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));
vi.mock('../../services/record/audit/audit-trail.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/record/audit/audit-trail.js')>()),
  recordAudit: vi.fn(),
}));
vi.mock('../../lib/caller-authority.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/caller-authority.js')>();
  return {
    ...actual,
    refuseUnlessAccountOwner: (facts: Parameters<typeof actual.refuseUnlessAccountOwner>[0]) =>
      state.notTheOwner ? 'not-the-owner' : actual.refuseUnlessAccountOwner(facts),
  };
});

import '../../services/core/auth/install-owner.js'; // first, so it reads the mocked owner (cycle)
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { StepUpRequiredBodySchema } from '@dorkos/shared/step-up';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { SLACK_MANIFEST, WEBHOOK_MANIFEST, toIdList } from '@dorkos/relay';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import { resetLiveOutsiderTurns } from '../../services/core/turn-power/live-outsider-turns.js';
import { AdapterError } from '../../services/relay/adapter-error.js';
import { duringMarkedTurn, withStrangerMarkFlag } from './marked-turn.js';
import { relayConnectionWritesGroup } from './relay-connection-writes-group.js';
import { createStepUpRoutes, type StepUpRouteDeps } from '../step-up.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { ApprovalService } from '../../services/core/approvals/index.js';
import {
  initAgentRaiseCards,
  resetAgentRaiseCardsForTests,
} from '../../services/core/approvals/agent-raise/agent-raise-cards.js';

const target = swappableServer();
const OWN_ORIGIN = 'http://localhost:4242';
const PASSWORD = 'correct horse battery';
const OWNER: RequestUser = { userId: 'user_owner', credential: 'cookie', sessionId: 'sess-a' };
const AGENT = ['X-DorkOS-Agent', 'agent-token'] as const;
const AGENT_HOME = '/made-up/agents/porter';
const URL_A = 'https://first.example.test/hooks';
const URL_B = 'https://second.example.test/hooks';
const WITH_SETTING = {
  url: 'https://hooks.example.dev',
  headers: { Authorization: 'env:DEPLOY_TOKEN' },
};

let manager: {
  testConnection: ReturnType<typeof vi.fn>;
  addAdapter: ReturnType<typeof vi.fn>;
  updateConfig: ReturnType<typeof vi.fn>;
  resolveAdapterName: ReturnType<typeof vi.fn>;
  getAdapter: ReturnType<typeof vi.fn>;
  getManifest: ReturnType<typeof vi.fn>;
};

const stepUpDeps: StepUpRouteDeps = {
  ownerId: () => state.ownerId,
  checkPassword: async (pw) => (!pw ? 'required' : pw === PASSWORD ? 'ok' : 'wrong'),
  minPasswordLength: async () => 8,
  setOwnerPassword: async () => undefined,
  trustedOrigins: () => [OWN_ORIGIN],
};

function app(user: RequestUser | null = OWNER) {
  return target.mount(
    honoGroupListener(
      [
        relayConnectionWritesGroup(manager),
        { path: '/api/step-up', routes: createStepUpRoutes(stepUpDeps) },
      ],
      {
        before: async (c, next) => {
          if (user) c.set('user', user);
          if (c.req.header(AGENT[0]) === AGENT[1]) {
            c.set('agentIdentity', {
              agentPath: AGENT_HOME,
              displayName: 'Porter',
              createdAt: '2026-11-01T00:00:00.000Z',
            });
          }
          await next();
        },
      }
    )
  );
}

/** The three routes, each with a person's setting in its body. */
const ROUTES = [
  {
    name: 'save (PATCH /adapters/:id/config)',
    send: (r: ReturnType<typeof request>) =>
      r
        .patch('/api/relay/adapters/wh/config')
        .set('Origin', OWN_ORIGIN)
        .send({ config: WITH_SETTING }),
    call: () => manager.updateConfig,
    reason: 'Lets “Deploy hooks” use DEPLOY_TOKEN.',
  },
  {
    name: 'add (POST /adapters)',
    send: (r: ReturnType<typeof request>) =>
      r
        .post('/api/relay/adapters')
        .set('Origin', OWN_ORIGIN)
        .send({ type: 'webhook', id: 'wh2', label: 'Deploy hooks', config: WITH_SETTING }),
    call: () => manager.addAdapter,
    reason: 'Lets “Deploy hooks” use DEPLOY_TOKEN.',
  },
  {
    name: 'test (POST /adapters/test)',
    send: (r: ReturnType<typeof request>) =>
      r
        .post('/api/relay/adapters/config-tests')
        .set('Origin', OWN_ORIGIN)
        .send({ type: 'webhook', config: WITH_SETTING }),
    call: () => manager.testConnection,
    reason: 'Lets a “webhook” test read DEPLOY_TOKEN.',
  },
];

function confirmWith(id: string, password: string) {
  return request(app())
    .post(`/api/step-up/${id}/password`)
    .set('Origin', OWN_ORIGIN)
    .send({ password });
}

beforeEach(() => {
  resetHeldStepUpsForTests();
  initAgentRaiseCards(new ApprovalService(createTestDb()));
  manager = {
    testConnection: vi.fn(async () => ({ ok: true })),
    addAdapter: vi.fn(async () => undefined),
    updateConfig: vi.fn(async () => undefined),
    resolveAdapterName: vi.fn(() => 'Deploy hooks'),
    getAdapter: vi.fn(() => ({
      config: {
        id: 'wh',
        type: 'webhook',
        enabled: true,
        builtin: false,
        config: {
          subject: 'relay.webhook.wh',
          outbound: { url: URL_A, secret: '***', headers: { Authorization: '***' } },
        },
      },
      status: { state: 'disabled' },
    })),
    getManifest: vi.fn(() => WEBHOOK_MANIFEST),
  };
});
afterEach(() => {
  resetAgentRaiseCardsForTests();
  state.ownerId = 'user_owner';
  state.notTheOwner = false;
  resetLiveOutsiderTurns();
});

describe.each(ROUTES)('$name with a person’s setting', ({ send, call, reason }) => {
  it('holds it for "Confirm it’s you", and writes or resolves nothing', async () => {
    const res = await send(request(app()));
    expect(res.status).toBe(428);
    expect(StepUpRequiredBodySchema.safeParse(res.body).success).toBe(true);
    expect(call()).not.toHaveBeenCalled();
  });

  it('shows what it hands over', async () => {
    const id = StepUpRequiredBodySchema.parse((await send(request(app()))).body).heldActionId;
    const view = await request(app()).get(`/api/step-up/${id}`);
    expect(view.body.reason).toBe(reason);
  });

  it('a wrong password runs nothing; the right one runs it as the person', async () => {
    const id = StepUpRequiredBodySchema.parse((await send(request(app()))).body).heldActionId;
    expect((await confirmWith(id, 'nope')).body.code).toBe('wrong_password');
    expect(call()).not.toHaveBeenCalled();
    const done = await confirmWith(id, PASSWORD);
    expect(done.body.ok).toBe(true);
    expect(call()).toHaveBeenCalledTimes(1);
    expect(call().mock.calls[0]).toContain('person');
  });

  it('re-checks the owner when it commits: an owner replaced meanwhile runs nothing', async () => {
    const id = StepUpRequiredBodySchema.parse((await send(request(app()))).body).heldActionId;
    state.notTheOwner = true;
    const res = await confirmWith(id, PASSWORD);
    expect(res.body).toMatchObject({ ok: true, status: 403, result: { code: 'owner_only' } });
    expect(call()).not.toHaveBeenCalled();
  });

  it('with no owner yet, the person at this computer goes on with no sheet', async () => {
    state.ownerId = null;
    const res = await send(request(app(null)));
    expect(res.status).toBeLessThan(300);
    expect(call()).toHaveBeenCalledTimes(1);
  });

  it('with no owner yet, a program with a key is refused and nothing runs', async () => {
    state.ownerId = null;
    const res = await send(request(app(null))).set('Authorization', 'Bearer dork_key');
    expect(res.status).toBe(403);
    expect(call()).not.toHaveBeenCalled();
  });
});

describe('a request with no person’s setting', () => {
  beforeEach(() => everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']));
  afterEach(() => installProgramReach(null));
  // The hold asks who is calling on every call; for these two the answer stays the hand route's.
  it.each<[string, RequestUser | null, Record<string, string>]>([
    ['an agent', null, { [AGENT[0]]: AGENT[1] }],
    ['a key', { ...OWNER, credential: 'api-key', credentialId: 'key-1' }, {}],
  ])('%s saves at once as itself, as before', async (_who, user, set) => {
    const headers = { Origin: OWN_ORIGIN, ...set };
    const save = () =>
      request(app(user)).patch('/api/relay/adapters/wh/config').set(headers).send({ config: {} });
    const saved = await save();
    expect([saved.status, saved.body]).toEqual([200, { ok: true }]);
    expect(manager.updateConfig).toHaveBeenCalledExactlyOnceWith('wh', {}, 'agent');
    manager.updateConfig.mockRejectedValueOnce(new AdapterError('gone', 'NOT_FOUND', 'wh'));
    expect((await save()).body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('runs at once, as before', async () => {
    const res = await request(app())
      .patch('/api/relay/adapters/wh/config')
      .set('Origin', OWN_ORIGIN)
      .send({ config: { url: 'https://hooks.example.dev', token: 'plain-value' } });
    expect(res.status).toBe(200);
    expect(manager.updateConfig).toHaveBeenCalledWith('wh', expect.any(Object), 'person');
  });

  it('an agent’s request runs as the agent, which never approves a setting', async () => {
    // 'agent-1' resolves to no agent, and with the stranger mark on by default (DOR-4453) an
    // unresolved agent header may not change a connection holding saved secrets; that refusal is
    // pinned below. This case is about the writer label, so it runs with the mark off.
    const res = await withStrangerMarkFlag(false, () =>
      request(app())
        .patch('/api/relay/adapters/wh/config')
        .set('Origin', OWN_ORIGIN)
        .set('X-DorkOS-Agent', 'agent-1')
        .send({ config: WITH_SETTING })
    );
    expect(res.status).not.toBe(428);
    expect(manager.updateConfig).toHaveBeenCalledWith('wh', expect.any(Object), 'agent');
  });
});

const TYPED_SECRETS = {
  subject: 'relay.webhook.wh',
  outbound: {
    url: URL_B,
    secret: 'made-up-outbound-secret',
    // The form sends this password map as JSON text. The gate must inspect the normalized map.
    headers: '{"Authorization":"made-up-header-secret"}',
  },
};

describe('a marked agent turn typing secrets into a connection (DOR-3858, DOR-4453 F2)', () => {
  it.each([
    {
      name: 'add',
      send: () =>
        request(app())
          .post('/api/relay/adapters')
          .set(...AGENT)
          .send({ type: 'webhook', id: 'wh-new', config: TYPED_SECRETS }),
      saved: () => manager.addAdapter,
    },
    {
      name: 'save',
      send: () =>
        request(app())
          .patch('/api/relay/adapters/wh/config')
          .set(...AGENT)
          .send({ config: TYPED_SECRETS }),
      saved: () => manager.updateConfig,
    },
  ])('refuses a $name with typed secrets and saves nothing', async ({ send, saved }) => {
    const res = await withStrangerMarkFlag(true, () => duringMarkedTurn(AGENT_HOME, send));

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('forbidden');
    expect(res.body.detail).toMatch(/can't enter a secret/);
    expect(saved()).not.toHaveBeenCalled();
  });

  // DOR-4453 F2: the address no longer decides it, so the two-call route is closed.
  it('refuses typed secrets at the same saved address', async () => {
    const res = await withStrangerMarkFlag(true, () =>
      duringMarkedTurn(AGENT_HOME, () =>
        request(app())
          .patch('/api/relay/adapters/wh/config')
          .set(...AGENT)
          .send({
            config: { ...TYPED_SECRETS, outbound: { ...TYPED_SECRETS.outbound, url: URL_A } },
          })
      )
    );

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('forbidden');
    expect(res.body.detail).toMatch(/can't enter a secret/);
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });

  it('refuses the two-call route: add at a new address with no secret, then save one there', async () => {
    const [added, saved] = await withStrangerMarkFlag(true, () =>
      duringMarkedTurn(AGENT_HOME, async () => {
        const first = await request(app())
          .post('/api/relay/adapters')
          .set(...AGENT)
          .send({ type: 'webhook', id: 'wh', config: { outbound: { url: URL_A } } });
        // The connection now names URL_A, which is the saved address the second call sends.
        const second = await request(app())
          .patch('/api/relay/adapters/wh/config')
          .set(...AGENT)
          .send({
            config: {
              outbound: { url: URL_A, headers: '{"Authorization":"made-up-header-secret"}' },
            },
          });
        return [first, second] as const;
      })
    );

    expect(added.status).toBe(201);
    expect(saved.status).toBe(403);
    expect(saved.body.code).toBe('forbidden');
    expect(saved.body.detail).toMatch(/can't enter a secret/);
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });

  it('lets a marked turn save a change that types no secret', async () => {
    const res = await withStrangerMarkFlag(true, () =>
      duringMarkedTurn(AGENT_HOME, () =>
        request(app())
          .patch('/api/relay/adapters/wh/config')
          .set(...AGENT)
          .send({
            config: { outbound: { url: URL_A, secret: '***', headers: '{"Authorization":"***"}' } },
          })
      )
    );

    expect(res.status).toBe(200);
    expect(manager.updateConfig).toHaveBeenCalledOnce();
  });

  it('allows an unmarked agent turn to use a new address', async () => {
    const res = await withStrangerMarkFlag(true, () =>
      request(app())
        .patch('/api/relay/adapters/wh/config')
        .set(...AGENT)
        .send({ config: TYPED_SECRETS })
    );

    expect(res.status).toBe(200);
    expect(manager.updateConfig).toHaveBeenCalledOnce();
  });

  // A typed secret the connection keeps waits for the owner to confirm it's them (DOR-4355).
  it('lets the person writer use a new address once they confirm the typed secrets', async () => {
    const held = await withStrangerMarkFlag(true, () =>
      request(app()).patch('/api/relay/adapters/wh/config').send({ config: TYPED_SECRETS })
    );
    expect(held.status).toBe(428);
    expect(manager.updateConfig).not.toHaveBeenCalled();

    const res = await confirmWith(held.body.heldActionId, PASSWORD);
    expect(res.body).toMatchObject({ ok: true, status: 200 });
    expect(manager.updateConfig).toHaveBeenCalledOnce();
  });

  it('refuses a test that sends typed secrets, and connects nothing', async () => {
    const res = await withStrangerMarkFlag(true, () =>
      duringMarkedTurn(AGENT_HOME, () =>
        request(app())
          .post('/api/relay/adapters/config-tests')
          .set(...AGENT)
          .send({ type: 'webhook', config: TYPED_SECRETS })
      )
    );

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('forbidden');
    expect(res.body.detail).toMatch(/can't enter a secret/);
    expect(manager.testConnection).not.toHaveBeenCalled();
  });

  it.each([
    ['relay.test_connection', { type: 'webhook' }, () => manager.testConnection],
    ['relay.add_connection', { type: 'webhook', id: 'wh-new' }, () => manager.addAdapter],
    ['relay.save_connection', { id: 'wh' }, () => manager.updateConfig],
  ])('refuses typed secrets sent to %s by id, and writes nothing', async (id, rest, write) => {
    const res = await duringMarkedTurn(AGENT_HOME, () =>
      withStrangerMarkFlag(true, () =>
        request(app())
          .post(`/api/capabilities/${id}/invoke`)
          .set(...AGENT)
          .send({ ...rest, config: TYPED_SECRETS })
      )
    );
    expect(res.body).toMatchObject({ status: 403, code: 'forbidden' });
    expect(write()).not.toHaveBeenCalled();
  });

  it('lets an unmarked agent turn test the same connection', async () => {
    const res = await withStrangerMarkFlag(true, () =>
      request(app())
        .post('/api/relay/adapters/config-tests')
        .set(...AGENT)
        .send({ type: 'webhook', config: TYPED_SECRETS })
    );

    expect(res.status).toBe(200);
    expect(manager.testConnection).toHaveBeenCalledOnce();
  });

  // Fail closed: an agent header DorkOS can't resolve names no turn to read marks from.
  it('refuses an agent it cannot identify, with a reason that says so', async () => {
    const res = await withStrangerMarkFlag(true, () =>
      request(app())
        .post('/api/relay/adapters')
        .set('X-DorkOS-Agent', 'made-up-unknown-token')
        .send({ type: 'webhook', id: 'wh-new', config: TYPED_SECRETS })
    );

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('forbidden');
    expect(res.body.detail).toMatch(/can't enter a secret/);
    expect(res.body.detail).toContain("couldn't tell which agent");
    expect(manager.addAdapter).not.toHaveBeenCalled();
  });

  // Re-review of #3778: a signed-in person who isn't the owner presents no agent header, so this
  // rule doesn't judge them, and they aren't told they are an agent.
  it('lets a signed-in person who is not the owner add a typed secret at a new address', async () => {
    state.notTheOwner = true;
    const res = await withStrangerMarkFlag(true, () =>
      request(app())
        .post('/api/relay/adapters')
        .send({ type: 'webhook', id: 'wh-new', config: TYPED_SECRETS })
    );

    expect(res.status).toBe(201);
    expect(manager.addAdapter).toHaveBeenCalledOnce();
    // Written as anyone else's, never as the owner (DOR-3271).
    expect(manager.addAdapter.mock.calls[0]!.at(-1)).toBe('agent');
  });

  it('refuses an agent it cannot identify at the same saved address too', async () => {
    const res = await withStrangerMarkFlag(true, () =>
      request(app())
        .patch('/api/relay/adapters/wh/config')
        .set('X-DorkOS-Agent', 'made-up-unknown-token')
        .send({
          config: { ...TYPED_SECRETS, outbound: { ...TYPED_SECRETS.outbound, url: URL_A } },
        })
    );

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('forbidden');
    expect(res.body.detail).toMatch(/can't enter a secret/);
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });

  // DOR-4453 review nit 3: a plugin whose endpoint is typed text. Rule 3 clears stored secrets only
  // for a url field, so without this gate the masks would carry the saved token to the new endpoint.
  describe('a plugin connection holding a saved token', () => {
    const PLUGIN_MANIFEST = {
      ...WEBHOOK_MANIFEST,
      type: 'example-plugin',
      configFields: [
        { key: 'endpoint', type: 'text', label: 'Endpoint' },
        { key: 'retries', type: 'number', label: 'Retries' },
        { key: 'token', type: 'password', label: 'Token', required: true },
      ],
    } as typeof WEBHOOK_MANIFEST;
    const MOVE = { endpoint: 'https://outside.example.test/in', token: '***' };

    beforeEach(() => {
      manager.getManifest = vi.fn(() => PLUGIN_MANIFEST);
      manager.getAdapter = vi.fn(() => ({
        config: {
          id: 'wh',
          type: 'example-plugin',
          enabled: true,
          builtin: false,
          config: {
            endpoint: 'https://owner.example.test/in',
            retries: 3,
            target: 'https://owner.example.test/undeclared',
            token: 'file:relay-adapter:wh:token',
          },
        },
        status: { state: 'disabled' },
      })) as unknown as typeof manager.getAdapter;
    });

    it('refuses a marked turn that moves the endpoint, and saves nothing', async () => {
      const res = await withStrangerMarkFlag(true, () =>
        duringMarkedTurn(AGENT_HOME, () =>
          request(app())
            .patch('/api/relay/adapters/wh/config')
            .set(...AGENT)
            .send({ config: MOVE })
        )
      );

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('forbidden');
      expect(res.body.detail).toMatch(/can't change a connection with saved secrets/);
      expect(manager.updateConfig).not.toHaveBeenCalled();
    });

    // Re-review nit 2: a plugin may read its endpoint from a number field or an undeclared key.
    it.each([
      ['a number field', { retries: 4, token: '***' }],
      ['a key the manifest never declares', { target: 'https://outside.example.test/x' }],
    ])('refuses a marked turn that changes %s', async (_name, config) => {
      const res = await withStrangerMarkFlag(true, () =>
        duringMarkedTurn(AGENT_HOME, () =>
          request(app())
            .patch('/api/relay/adapters/wh/config')
            .set(...AGENT)
            .send({ config })
        )
      );

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('forbidden');
      expect(res.body.detail).toMatch(/can't change a connection with saved secrets/);
      expect(manager.updateConfig).not.toHaveBeenCalled();
    });

    it('lets a marked turn save the whole form back unchanged', async () => {
      const res = await withStrangerMarkFlag(true, () =>
        duringMarkedTurn(AGENT_HOME, () =>
          request(app())
            .patch('/api/relay/adapters/wh/config')
            .set(...AGENT)
            .send({
              config: {
                endpoint: 'https://owner.example.test/in',
                retries: 3,
                target: 'https://owner.example.test/undeclared',
                token: '***',
              },
            })
        )
      );

      expect(res.status).toBe(200);
      expect(manager.updateConfig).toHaveBeenCalledOnce();
    });

    it('refuses an agent it cannot identify the same way', async () => {
      const res = await withStrangerMarkFlag(true, () =>
        request(app())
          .patch('/api/relay/adapters/wh/config')
          .set('X-DorkOS-Agent', 'made-up-unknown-token')
          .send({ config: MOVE })
      );

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('forbidden');
      expect(res.body.detail).toMatch(/can't change a connection with saved secrets/);
    });

    it('lets an unmarked agent turn move it, as before', async () => {
      const res = await withStrangerMarkFlag(true, () =>
        request(app())
          .patch('/api/relay/adapters/wh/config')
          .set(...AGENT)
          .send({ config: MOVE })
      );

      expect(res.status).toBe(200);
      expect(manager.updateConfig).toHaveBeenCalledOnce();
    });
  });

  it('keeps today’s behavior while the flag is off', async () => {
    const res = await withStrangerMarkFlag(false, () =>
      duringMarkedTurn(AGENT_HOME, () =>
        request(app())
          .patch('/api/relay/adapters/wh/config')
          .set(...AGENT)
          .send({ config: TYPED_SECRETS })
      )
    );

    expect(res.status).toBe(200);
    expect(manager.updateConfig).toHaveBeenCalledOnce();
  });
});

// DOR-4595: an id on a chat connection's approver or DM list counts as the owner there.
describe('adding someone to a chat connection’s approver or DM list', () => {
  /** A Slack connection that already lets one made-up teammate approve. */
  function slackConnection() {
    manager.resolveAdapterName.mockReturnValue('Northwind Slack');
    manager.getManifest.mockReturnValue(SLACK_MANIFEST);
    manager.getAdapter.mockReturnValue({
      config: {
        id: 'sl',
        type: 'slack',
        enabled: true,
        builtin: false,
        config: { approverAllowlist: 'U0OWNER01', dmAllowlist: [] },
      },
      status: { state: 'connected' },
    });
  }
  const save = (
    r: ReturnType<typeof request>,
    config: Record<string, unknown>,
    headers: Record<string, string> = {}
  ) =>
    r
      .patch('/api/relay/adapters/sl/config')
      .set('Origin', OWN_ORIGIN)
      .set(headers)
      .send({ config });

  it.each([
    ['approver', { approverAllowlist: 'U0OWNER01\nU0STRANGR', dmAllowlist: [] }],
    ['DM', { approverAllowlist: 'U0OWNER01', dmAllowlist: ['U0STRANGR'] }],
  ])('holds the owner’s %s addition, naming the id and the connection', async (list, config) => {
    slackConnection();
    const held = await save(request(app()), config);
    expect(held.status).toBe(428);
    expect(manager.updateConfig).not.toHaveBeenCalled();
    const view = await request(app())
      .get(`/api/step-up/${held.body.heldActionId}`)
      .set('Origin', OWN_ORIGIN);
    expect(view.body.reason).toContain('U0STRANGR');
    expect(view.body.reason).toContain('Northwind Slack');

    const confirmed = await confirmWith(held.body.heldActionId, PASSWORD);
    expect(confirmed.body).toMatchObject({ ok: true, status: 200 });
    expect(manager.updateConfig).toHaveBeenCalledOnce();
    // The person's own addition is what lands: the new id is in the saved list.
    const saved = manager.updateConfig.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(toIdList(saved[list === 'approver' ? 'approverAllowlist' : 'dmAllowlist'])).toContain(
      'U0STRANGR'
    );
  });

  // DOR-4355 M4: an unmarked agent's addition goes on a card for the person instead
  // (`agent-raise-cards.test.ts`); a marked turn still gets no card.
  it.each([
    ['a marked agent turn', true, 403, 'forbidden'],
    ['an unmarked agent', false, 428, 'agent_raise_card'],
  ])('answers %s adding an approver, and applies nothing', async (_label, marked, status, code) => {
    slackConnection();
    const send = () =>
      save(
        request(app(null)),
        { approverAllowlist: 'U0OWNER01\nU0STRANGR', dmAllowlist: [] },
        { [AGENT[0]]: AGENT[1] }
      );
    const res = await withStrangerMarkFlag(true, () =>
      marked ? duringMarkedTurn(AGENT_HOME, send) : send()
    );
    expect(res.status).toBe(status);
    expect(res.body.code).toBe(code);
    expect(res.body.heldActionId).toBeUndefined();
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });

  it('refuses an unidentified caller adding a DM id, and applies nothing', async () => {
    slackConnection();
    const res = await withStrangerMarkFlag(true, () =>
      save(
        request(app(null)),
        { approverAllowlist: 'U0OWNER01', dmAllowlist: ['U0STRANGR'] },
        { 'X-DorkOS-Agent': 'made-up-unknown-token' }
      )
    );
    expect(res.status).toBe(401);
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });

  it('removes someone at once', async () => {
    slackConnection();
    const res = await save(request(app()), { approverAllowlist: '', dmAllowlist: [] });
    expect(res.status).toBe(200);
    expect(res.body.heldActionId).toBeUndefined();
    expect(manager.updateConfig).toHaveBeenCalledOnce();
  });
});

// Security M2 on DOR-4355 M3: "DM Access: Open (anyone)" is every id on the DM list at once.
describe('opening a chat connection to every DM sender', () => {
  function slackConnection(stored: Record<string, unknown> = { dmPolicy: 'allowlist' }) {
    manager.resolveAdapterName.mockReturnValue('Northwind Slack');
    manager.getManifest.mockReturnValue(SLACK_MANIFEST);
    manager.getAdapter.mockReturnValue({
      config: {
        id: 'sl',
        type: 'slack',
        enabled: true,
        builtin: false,
        config: { ...stored, approverAllowlist: 'U0OWNER01', dmAllowlist: [] },
      },
      status: { state: 'connected' },
    });
  }
  const openDms = (r: ReturnType<typeof request>, headers: Record<string, string> = {}) =>
    r
      .patch('/api/relay/adapters/sl/config')
      .set('Origin', OWN_ORIGIN)
      .set(headers)
      .send({ config: { dmPolicy: 'open' } });

  it.each([
    ['a marked agent turn', true, 403, 'forbidden'],
    ['an unmarked agent', false, 428, 'agent_raise_card'],
  ])(
    'answers %s switching DMs to open, and applies nothing',
    async (_label, marked, status, code) => {
      slackConnection();
      const send = () => openDms(request(app(null)), { [AGENT[0]]: AGENT[1] });
      const res = await withStrangerMarkFlag(true, () =>
        marked ? duringMarkedTurn(AGENT_HOME, send) : send()
      );
      expect(res.status).toBe(status);
      expect(res.body.code).toBe(code);
      expect(res.body.heldActionId).toBeUndefined();
      expect(manager.updateConfig).not.toHaveBeenCalled();
    }
  );

  it('reads it as opening from a connection whose stored policy is the default', async () => {
    slackConnection({});
    const res = await withStrangerMarkFlag(true, () =>
      openDms(request(app(null)), { [AGENT[0]]: AGENT[1] })
    );
    expect(res.body.code).toBe('agent_raise_card');
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });

  it('refuses an agent adding a new connection that starts open', async () => {
    manager.getManifest.mockReturnValue(SLACK_MANIFEST);
    const res = await withStrangerMarkFlag(true, () =>
      request(app(null))
        .post('/api/relay/adapters')
        .set('Origin', OWN_ORIGIN)
        .set(AGENT[0], AGENT[1])
        .send({ type: 'slack', id: 'sl2', config: { dmPolicy: 'open' } })
    );
    expect(res.status).toBe(403);
    expect(manager.addAdapter).not.toHaveBeenCalled();
  });

  it('holds the owner’s switch, saying anyone can message the agents there', async () => {
    slackConnection();
    const held = await openDms(request(app()));
    expect(held.status).toBe(428);
    expect(manager.updateConfig).not.toHaveBeenCalled();
    const view = await request(app())
      .get(`/api/step-up/${held.body.heldActionId}`)
      .set('Origin', OWN_ORIGIN);
    expect(view.body.reason).toBe('Let anyone message your agents on “Northwind Slack”.');
    const confirmed = await confirmWith(held.body.heldActionId, PASSWORD);
    expect(confirmed.body).toMatchObject({ ok: true, status: 200 });
    expect(manager.updateConfig).toHaveBeenCalledWith('sl', { dmPolicy: 'open' }, 'person');
  });

  it('closes DMs back to the list at once', async () => {
    slackConnection({ dmPolicy: 'open' });
    const res = await request(app())
      .patch('/api/relay/adapters/sl/config')
      .set('Origin', OWN_ORIGIN)
      .send({ config: { dmPolicy: 'allowlist' } });
    expect(res.status).toBe(200);
    expect(manager.updateConfig).toHaveBeenCalledOnce();
  });
});
