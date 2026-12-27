import type { RequestListener } from 'node:http';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import {
  createConnectorResourcesRoutes,
  type ConnectorResourcesRouterDeps,
} from '../connector-resources.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { withOwnerDoors } from './connector-owner-doors.js';
import type { ConnectionOwnerDeps } from '../../services/connectors/resources/owner-capabilities.js';
import type { ConnectionAccessDeps } from '../../services/connectors/owner-access/owner-access-capabilities.js';
import { ConnectorAuthenticationFlowError } from '../../services/connectors/resources/authentication-flow-service.js';
import { ConnectorAppActionsError } from '../../services/connectors/resources/app-actions-service.js';
import { ConnectorOperatorQueryError } from '../../services/connectors/resources/operator-query-service.js';
import { ConnectorSessionAccessError } from '../../services/connectors/resources/session-access-service.js';
import { ManagedConnectorCloudError } from '../../services/core/auth/cloud-link-client.js';
import { logger } from '../../lib/logger.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';

// Keys here are from before the reach, which keep all chats (spec `send-to-an-agent` §8.5,
// DOR-5325): this file pins each door's own answer to a key.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install. The routes' own
// login lookup is injected per case.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const fixtureTarget = swappableServer();

/** The hand group and its account doors on the mount (DOR-4978), in the app's order. */
type Deps = ConnectorResourcesRouterDeps &
  ConnectionOwnerDeps &
  Pick<ConnectionAccessDeps, 'sessionAccess' | 'audit'>;
const groups = (deps: Deps) => withOwnerDoors(createConnectorResourcesRoutes, deps);

// The gate verifies a presented key in every posture (DOR-5313): these are live keys.
useProgramKeys([{ bearer: 'program-key', keyId: 'key-program-key', userId: 'user-program' }]);

describe('connector resource routes', () => {
  let deps: Deps;
  let app: RequestListener;

  beforeEach(() => {
    deps = {
      resolveOwner: () => OWNER,
      loginEnabled: () => false,
      query: {
        catalog: vi.fn().mockResolvedValue({ services: [], warnings: [] }),
        listConnections: vi.fn().mockReturnValue([]),
        getConnection: vi.fn().mockReturnValue({ connection: { connectionId: 'connection-a' } }),
        disconnectImpact: vi.fn().mockReturnValue({ connectionId: 'connection-a' }),
        createdAtOf: vi.fn().mockReturnValue(new Map()),
        agentConnections: vi.fn().mockResolvedValue({ agentId: 'agent-a', connections: [] }),
        sessionConnections: vi
          .fn()
          .mockResolvedValue({ sessionId: 'session-a', agentId: 'agent-a', connections: [] }),
      },
      logos: { get: vi.fn().mockResolvedValue(undefined) },
      authentication: {
        start: vi.fn().mockResolvedValue({ flowId: 'flow-a', state: 'pending' }),
        reconnect: vi.fn().mockResolvedValue({ flowId: 'flow-b', state: 'pending' }),
        poll: vi.fn().mockResolvedValue({ flowId: 'flow-a', state: 'pending' }),
      },
      lifecycle: {
        remove: vi.fn(),
        rename: vi.fn().mockReturnValue({ connectionId: 'connection-a', lifecycle: 'connected' }),
        pause: vi.fn().mockResolvedValue({ connectionId: 'connection-a', lifecycle: 'paused' }),
        resume: vi.fn().mockResolvedValue({ connectionId: 'connection-a', lifecycle: 'connected' }),
        disconnect: vi
          .fn()
          .mockResolvedValue({ connectionId: 'connection-a', lifecycle: 'disconnected' }),
      },
      actions: {
        list: vi.fn().mockResolvedValue({ status: 'unlisted', toolkit: 'gmail' }),
      },
      signIns: { refreshOnDemand: vi.fn().mockResolvedValue(undefined) },
      sessionAccess: {
        setAccess: vi
          .fn()
          .mockResolvedValue({ sessionId: 'session-a', agentId: 'agent-a', connections: [] }),
      },
      audit: vi.fn(),
    } as unknown as Deps;
    app = honoGroupListener(groups(deps));
  });

  function api() {
    return request(fixtureTarget.mount(app));
  }

  // A connection reaches its app through this computer's DorkOS account, so
  // with login on connecting, reconnecting and disconnecting are the owner's
  // alone (DOR-2678).
  describe('with login on, the owner of this DorkOS alone', () => {
    function signedInAs(userId: string) {
      const signedIn = honoGroupListener(
        groups({
          ...deps,
          loginEnabled: () => true,
          isAccountOwner: (user) => user?.userId === 'user-owner',
        }),
        {
          before: async (c, next) => {
            c.set('user', { userId, credential: 'cookie' });
            await next();
          },
        }
      );
      return request(fixtureTarget.mount(signedIn));
    }

    it.each([
      ['connect an app', 'post', '/api/connectors/connections'],
      ['reconnect one', 'post', '/api/connectors/connections/connection-a/reconnect'],
      ['disconnect one', 'delete', '/api/connectors/connections/connection-a'],
      ['pause one', 'post', '/api/connectors/connections/connection-a/pause'],
    ] as const)('refuses a signed-in non-owner trying to %s', async (_name, method, url) => {
      const res = await signedInAs('user-member')[method](url).send({}).expect(403);
      expect(res.body.code).toBe('owner_only');
      expect(res.body.detail).toBe(
        'Only the owner of this DorkOS can manage the connections on its DorkOS account.'
      );
      expect(deps.authentication.start).not.toHaveBeenCalled();
      expect(deps.authentication.reconnect).not.toHaveBeenCalled();
      expect(deps.lifecycle.disconnect).not.toHaveBeenCalled();
      expect(deps.lifecycle.pause).not.toHaveBeenCalled();
    });

    it('lets the owner signed in to the app disconnect one', async () => {
      await signedInAs('user-owner').delete('/api/connectors/connections/connection-a').expect(200);
      expect(deps.lifecycle.disconnect).toHaveBeenCalled();
    });
  });

  it('serves a kept logo as an inert image a browser will not sniff or script', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>');
    vi.mocked(deps.logos.get).mockResolvedValue({ bytes: svg, contentType: 'image/svg+xml' });

    const response = await api().get('/api/connectors/catalog/logos/notion').expect(200);

    expect(deps.logos.get).toHaveBeenCalledWith('notion');
    expect(response.headers['content-type']).toBe('image/svg+xml');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox, frame-ancestors 'none'"
    );
    expect(response.headers['cache-control']).toBe('private, max-age=86400');
    expect(Buffer.from(response.body as Buffer).equals(svg)).toBe(true);
  });

  it('answers 404 for an app with no logo, without asking an owner', async () => {
    const resolveOwner = vi.fn(() => OWNER);
    const ownerless = honoGroupListener({
      path: '/api/connectors',
      routes: createConnectorResourcesRoutes({ ...deps, resolveOwner }),
    });

    const response = await request(fixtureTarget.mount(ownerless))
      .get('/api/connectors/catalog/logos/unknown-app')
      .expect(404);

    expect(resolveOwner).not.toHaveBeenCalled();

    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.body).toMatchObject({ code: 'not_found', detail: 'This app has no logo.' });
    expect(response.body).not.toHaveProperty('error');
    expect(response.headers['cache-control']).toBe('private, max-age=300');
  });

  it('keeps catalog account-free and validates its bounded query', async () => {
    await api().get('/api/connectors/catalog?q=gmail&limit=20').expect(200, {
      services: [],
      warnings: [],
    });
    expect(deps.query.catalog).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'gmail', limit: 20, signal: expect.any(AbortSignal) })
    );

    const invalid = await api().get('/api/connectors/catalog?unknown=private').expect(400);
    expect(invalid.body).toMatchObject({
      code: 'invalid_request',
      detail: 'Unrecognized key: "unknown".',
      issues: expect.any(Object),
    });
    expect(deps.query.catalog).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, '0', '1'])(
    'negotiates public catalog setup with cache separation: %s',
    async (version) => {
      const call = api().get('/api/connectors/catalog?q=mail&cursor=page2&limit=20');
      if (version) call.set('x-dorkos-catalog-auth-setup', version);
      const response = await call.expect(200);
      expect(response.headers.vary).toContain('x-dorkos-catalog-auth-setup');
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(deps.query.catalog).toHaveBeenCalledWith(
        expect.objectContaining({
          includeAuthenticationSetup: version === '1',
          query: 'mail',
          cursor: 'page2',
        })
      );
    }
  );

  it('removes only through the strict owner boundary', async () => {
    await api().delete('/api/connectors/connections/connection-a/listing').expect(204);
    expect(deps.lifecycle.remove).toHaveBeenCalledWith(OWNER, 'connection-a');
    vi.mocked(deps.lifecycle.remove).mockClear();
    await api()
      .delete('/api/connectors/connections/connection-a/listing?ownerId=foreign')
      .expect(400);
    await api()
      .delete('/api/connectors/connections/connection-a/listing')
      .set('X-DorkOS-Agent', 'agent-a')
      .expect(403);
    expect(deps.lifecycle.remove).not.toHaveBeenCalled();
  });

  it('lists an app’s actions for the owner only, through one named way', async () => {
    await api()
      .get('/api/connectors/apps/gmail/actions?providerInstanceId=provider-a')
      .expect(200, { status: 'unlisted', toolkit: 'gmail' });
    expect(deps.actions.list).toHaveBeenCalledWith(OWNER, {
      providerInstanceId: 'provider-a',
      toolkit: 'gmail',
    });

    vi.mocked(deps.actions.list).mockClear();
    await api().get('/api/connectors/apps/gmail/actions').expect(400);
    await api()
      .get('/api/connectors/apps/gmail/actions?providerInstanceId=provider-a&extra=1')
      .expect(400);
    const refused = await api()
      .get('/api/connectors/apps/gmail/actions?providerInstanceId=provider-a')
      .set('X-DorkOS-Agent', 'agent-a')
      .expect(403);
    expect(refused.body).toMatchObject({ code: 'person_only' });
    expect(deps.actions.list).not.toHaveBeenCalled();
  });

  it('maps an unknown way to 404 and a failed listing to 502', async () => {
    vi.mocked(deps.actions.list)
      .mockRejectedValueOnce(new ConnectorAppActionsError('provider_not_found', 'Not set up.'))
      .mockRejectedValueOnce(new ConnectorAppActionsError('actions_unavailable', 'Try again.'));
    await api()
      .get('/api/connectors/apps/gmail/actions?providerInstanceId=provider-a')
      .expect(404)
      .expect((res) => expect(res.body.code).toBe('app_not_set_up'));
    await api()
      .get('/api/connectors/apps/gmail/actions?providerInstanceId=provider-a')
      .expect(502)
      .expect((res) => {
        expect(res.body.code).toBe('upstream_unavailable');
      });
  });

  it('passes a known cloud refusal behind a failed listing through the honest mapping', async () => {
    const refusal = (code: 'unauthorized' | 'permission_upgrade_required' | 'unavailable') =>
      new ConnectorAppActionsError('actions_unavailable', 'Try again.', {
        cause: new ManagedConnectorCloudError(code, { status: 500 }),
      });
    vi.mocked(deps.actions.list)
      .mockRejectedValueOnce(refusal('unauthorized'))
      .mockRejectedValueOnce(refusal('permission_upgrade_required'))
      .mockRejectedValueOnce(refusal('unavailable'))
      .mockRejectedValueOnce(
        new ConnectorAppActionsError('actions_unavailable', 'Try again.', {
          cause: new Error('composio outage'),
        })
      );
    const url = '/api/connectors/apps/gmail/actions?providerInstanceId=provider-a';
    expect((await api().get(url).expect(401)).body.code).toBe('cloud_link_required');
    expect((await api().get(url).expect(401)).body.code).toBe('cloud_link_required');
    expect((await api().get(url).expect(503)).body.code).toBe('cloud_unavailable');
    const outage = await api().get(url).expect(502);
    expect(outage.body.code).toBe('upstream_unavailable');
    expect(JSON.stringify(outage.body)).not.toContain('composio outage');
  });

  it('answers a cloud refusal from any resource route honestly, not as a generic 500', async () => {
    vi.mocked(deps.query.listConnections).mockImplementationOnce(() => {
      throw new ManagedConnectorCloudError('request_failed', { status: 400 });
    });
    const response = await api().get('/api/connectors/connections').expect(502);
    expect(response.body.code).toBe('cloud_refused');
  });

  it('returns a useful generic error without exposing an internal failure', async () => {
    vi.mocked(deps.query.listConnections).mockImplementationOnce(() => {
      throw new Error('private upstream detail');
    });

    const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const failed = await api().get('/api/connectors/connections').expect(500);
    expect(failed.body).toMatchObject({
      code: 'internal_error',
      detail: 'DorkOS couldn’t finish that for this app. Try again.',
    });
    expect(JSON.stringify(failed.body)).not.toContain('private upstream detail');
    // The failure the body hides is the one the log must name, once.
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(
      '[Connectors] Connection request failed',
      expect.objectContaining({ error: expect.stringContaining('private upstream detail') })
    );
    logged.mockRestore();
  });

  it('asks the services whether sign-ins still hold before the owner reads the list or a panel', async () => {
    const order: string[] = [];
    vi.mocked(deps.signIns.refreshOnDemand).mockImplementation(() => {
      order.push('refresh');
      return Promise.resolve();
    });
    vi.mocked(deps.query.listConnections).mockImplementation(() => {
      order.push('list');
      return Promise.resolve([]);
    });
    vi.mocked(deps.query.getConnection).mockImplementation(() => {
      order.push('detail');
      return Promise.resolve({ connection: { connectionId: 'connection-a' } } as never);
    });

    await api().get('/api/connectors/connections').expect(200);
    await api().get('/api/connectors/connections/connection-a').expect(200);

    expect(order).toEqual(['refresh', 'list', 'refresh', 'detail']);
  });

  it('refuses inherited agent identity before every owner resource read', async () => {
    const response = await api()
      .get('/api/connectors/connections')
      .set('X-DorkOS-Agent', 'agent-a')
      .expect(403);

    expect(response.body).toMatchObject({ code: 'person_only' });
    expect(deps.query.listConnections).not.toHaveBeenCalled();
    expect(deps.signIns.refreshOnDemand).not.toHaveBeenCalled();
  });

  it('requires a strict idempotency claim before starting provider authentication', async () => {
    await api()
      .post('/api/connectors/connections')
      .send({ providerInstanceId: 'provider-a', toolkit: 'gmail' })
      .expect(400);
    expect(deps.authentication.start).not.toHaveBeenCalled();

    await api()
      .post('/api/connectors/connections')
      .send({
        providerInstanceId: 'provider-a',
        toolkit: 'gmail',
        idempotencyKey: 'connect-gmail',
      })
      .expect(201);
    expect(deps.authentication.start).toHaveBeenCalledWith(OWNER, {
      providerInstanceId: 'provider-a',
      toolkit: 'gmail',
      idempotencyKey: 'connect-gmail',
    });
  });

  describe('the way back into the app (returnTo)', () => {
    const start = {
      providerInstanceId: 'provider-a',
      toolkit: 'gmail',
      idempotencyKey: 'connect-gmail',
    };

    function withOrigins(origins: string[]) {
      const served = honoGroupListener({
        path: '/api/connectors',
        routes: createConnectorResourcesRoutes({ ...deps, servedOrigins: () => origins }),
      });
      return request(fixtureTarget.mount(served));
    }

    it.each([
      ['the app’s own address', 'http://localhost:4242/connections'],
      ['the live tunnel address', 'https://abc.ngrok.app/connections'],
      ['a desktop link to Connections', 'dorkos://connections'],
    ])('forwards %s', async (_label, returnTo) => {
      await withOrigins(['http://localhost:4242', 'https://abc.ngrok.app'])
        .post('/api/connectors/connections')
        .send({ ...start, returnTo })
        .expect(201);
      expect(deps.authentication.start).toHaveBeenCalledWith(OWNER, { ...start, returnTo });
    });

    it.each([
      ['another site', 'https://evil.example/connections'],
      ['a javascript: link', 'javascript:alert(1)'],
      ['a scheme-relative link', '//evil.example/connections'],
      ['userinfo before another host', 'http://localhost:4242@evil.example/connections'],
      ['an oversize value', `http://localhost:4242/connections?${'a'.repeat(4096)}`],
    ])('drops %s and still starts the connection', async (_label, returnTo) => {
      await withOrigins(['http://localhost:4242'])
        .post('/api/connectors/connections')
        .send({ ...start, returnTo })
        .expect(201);
      const [, forwarded] = vi.mocked(deps.authentication.start).mock.calls[0]!;
      expect(forwarded).toEqual(start);
      expect(forwarded).not.toHaveProperty('returnTo');
    });

    it('refuses a returnTo that is not text, as it would any malformed field', async () => {
      await withOrigins(['http://localhost:4242'])
        .post('/api/connectors/connections')
        .send({ ...start, returnTo: 42 })
        .expect(400);
      expect(deps.authentication.start).not.toHaveBeenCalled();
    });

    it('checks a reconnect’s way back the same way', async () => {
      const app = withOrigins(['http://localhost:4242']);
      await app
        .post('/api/connectors/connections/connection-a/reconnect')
        .send({ idempotencyKey: 'again', returnTo: 'http://localhost:4242/connections' })
        .expect(201);
      await app
        .post('/api/connectors/connections/connection-a/reconnect')
        .send({ idempotencyKey: 'again-2', returnTo: 'https://evil.example/connections' })
        .expect(201);
      expect(vi.mocked(deps.authentication.reconnect).mock.calls.map((call) => call[3])).toEqual([
        { returnTo: 'http://localhost:4242/connections' },
        {},
      ]);
    });
  });

  it('routes lifecycle and canonical agent/session reads through exact resource paths', async () => {
    await api().post('/api/connectors/connections/connection-a/pause').send({}).expect(200);
    await api()
      .get('/api/connectors/agents/agent-a/connections')
      .expect(200, { agentId: 'agent-a', connections: [], nextCursor: null });
    await api().get('/api/connectors/sessions/session-a/connections').expect(200, {
      sessionId: 'session-a',
      agentId: 'agent-a',
      connections: [],
      nextCursor: null,
    });

    expect(deps.lifecycle.pause).toHaveBeenCalledWith(
      OWNER,
      'connection-a',
      expect.any(AbortSignal)
    );
    expect(deps.query.agentConnections).toHaveBeenCalledWith(OWNER, 'agent-a');
    expect(deps.query.sessionConnections).toHaveBeenCalledWith(OWNER, 'session-a');
  });

  it('lets only the owner turn an app on or off for one chat', async () => {
    await api()
      .put('/api/connectors/sessions/session-a/connections/connection-a')
      .send({ on: false })
      .expect(200, { sessionId: 'session-a', agentId: 'agent-a', connections: [] });
    expect(deps.sessionAccess.setAccess).toHaveBeenCalledWith(OWNER, 'session-a', 'connection-a', {
      on: false,
    });
    // Security: the record names the chat, the app and which way it was switched.
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'connectors.set_chat_connection',
        target: { type: 'connection', id: 'connection-a' },
        change: [
          { field: 'chat', after: 'session-a' },
          { field: 'on', after: false },
        ],
      })
    );

    vi.mocked(deps.sessionAccess.setAccess).mockClear();
    const refused = await api()
      .put('/api/connectors/sessions/session-a/connections/connection-a')
      .set('X-DorkOS-Agent', 'agent-a')
      .send({ on: true })
      .expect(403);
    expect(refused.body).toMatchObject({ code: 'person_only' });
    await api()
      .put('/api/connectors/sessions/session-a/connections/connection-a')
      .set('Authorization', 'Bearer program-key')
      .send({ on: true })
      .expect(403);
    await api()
      .put('/api/connectors/sessions/session-a/connections/connection-a')
      .send({ on: 'yes' })
      .expect(400);
    await api()
      .put('/api/connectors/sessions/session-a/connections/connection-a')
      .send({ on: true, grant: 'everything' })
      .expect(400);
    expect(deps.sessionAccess.setAccess).not.toHaveBeenCalled();
  });

  it('answers 404 when the chat’s agent was not given the app it tries to switch', async () => {
    vi.mocked(deps.sessionAccess.setAccess).mockRejectedValueOnce(
      new ConnectorOperatorQueryError('connection_not_found', 'Nothing to switch.')
    );
    await api()
      .put('/api/connectors/sessions/session-a/connections/connection-b')
      .send({ on: true })
      .expect(404)
      .expect((res) => {
        expect(res.body.code).toBe('not_found');
        expect(JSON.stringify(res.body)).not.toContain('Nothing to switch.');
      });
  });

  it('answers 409 with the owner’s words when turning on would drop another agent’s limit', async () => {
    vi.mocked(deps.sessionAccess.setAccess).mockRejectedValueOnce(
      new ConnectorSessionAccessError('session_access_other_agent', 'Limited for another agent.')
    );
    await api()
      .put('/api/connectors/sessions/session-a/connections/connection-a')
      .send({ on: true })
      .expect(409)
      .expect((res) =>
        expect(res.body).toMatchObject({
          code: 'other_agent_chat',
          detail: 'This chat’s access is set for another agent, so it can’t change here.',
        })
      );
  });

  it('passes an owned reconnect identity unchanged and keeps foreign accounts hidden', async () => {
    await api()
      .post('/api/connectors/connections/connection-a/reconnect')
      .send({ idempotencyKey: 'reconnect-valid' })
      .expect(201, { flowId: 'flow-b', state: 'pending' });
    expect(deps.authentication.reconnect).toHaveBeenCalledWith(
      OWNER,
      'connection-a',
      'reconnect-valid',
      {}
    );

    vi.mocked(deps.authentication.reconnect).mockRejectedValueOnce(
      new ConnectorAuthenticationFlowError('connection_not_found', 'Connection not found.')
    );
    await api()
      .post('/api/connectors/connections/another-owner/reconnect')
      .send({ idempotencyKey: 'reconnect-foreign' })
      .expect(404)
      .expect((res) => expect(res.body.code).toBe('not_found'));
  });
});
