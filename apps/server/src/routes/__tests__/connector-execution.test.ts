/** Public program execution, access, and usage authority tests. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { createServerPrincipal } from '../../services/connectors/principal/server-principal.js';
import { createConnectorExecutionRoutes } from '../connector-execution.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { withOwnerDoors } from './connector-owner-doors.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { CONNECTOR_USAGE_LIMIT_MAX } from '@dorkos/shared/paging';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { ManagedConnectorCloudError } from '../../services/core/auth/cloud-link-client.js';

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install. The routes' own
// login lookup is injected per case, and each case sets the user the gate
// would have proved (`before` below), as the Express version stubbed
// `res.locals.user`.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;

// The gate verifies a presented key in every posture (DOR-5313): these are live keys.
useProgramKeys([{ bearer: 'verified', keyId: 'credential-a', userId: 'user-a' }]);
const fixtureTarget = swappableServer();

describe('connector execution routes', () => {
  const invoke = vi.fn();
  const capabilityIdForTarget = vi.fn();
  const listConnections = vi.fn();
  const listOperations = vi.fn();
  const listAgentUsage = vi.fn();
  const listOperatorUsage = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    capabilityIdForTarget.mockReturnValue('connectors.execute_write');
    invoke.mockResolvedValue({
      logicalOperationId: 'logical-a',
      attemptCount: 1,
      result: { status: 'success', data: { ok: true } },
    });
    listConnections.mockResolvedValue({ connections: [] });
    listOperations.mockResolvedValue({ connectionId: 'connection-a', operations: [] });
    listAgentUsage.mockResolvedValue({ items: [] });
    listOperatorUsage.mockReturnValue({ items: [] });
  });

  function buildApp(
    options: {
      user?: RequestUser;
      migrationFailed?: boolean;
    } = {}
  ) {
    const access = { listConnections, listOperations, listAgentUsage, listOperatorUsage };
    return honoGroupListener(
      withOwnerDoors(
        createConnectorExecutionRoutes,
        {
          connectorRegistry: {
            migrationHealth: () =>
              options.migrationFailed
                ? { status: 'migration_failed', error: 'connector migration failed' }
                : { status: 'ready', migrated: false },
          },
          capabilities: { invoke },
          authorization: { capabilityIdForTarget },
          access,
          eventAccess: {
            listSubscriptions: vi.fn().mockResolvedValue({ agentId: 'agent-a', subscriptions: [] }),
          },
          programPrincipals: {
            mint: (user, owner) =>
              user.credentialId
                ? createServerPrincipal({
                    kind: 'program',
                    owner,
                    credentialId: user.credentialId,
                  })
                : undefined,
          },
          resolveOwner: () => OWNER,
          loginEnabled: () => Boolean(options.user),
          isAccountOwner: (user) => user?.userId === 'user-a',
          trustedOrigins: () => ['http://localhost:4242'],
        },
        { usage: access }
      ),
      {
        before: async (c, next) => {
          if (options.user) c.set('user', options.user);
          await next();
        },
      }
    );
  }

  const PROGRAM_USER = {
    userId: 'user-a',
    credential: 'api-key',
    credentialId: 'credential-a',
  } as const;
  const EXECUTION = {
    agentId: 'agent-a',
    connectionId: 'connection-a',
    operationRevisionId: 'revision-a',
    arguments: { query: 'hello' },
  };

  it('derives the capability and forwards exact program authority through REST', async () => {
    const response = await request(fixtureTarget.mount(buildApp({ user: PROGRAM_USER })))
      .post('/api/connectors/executions')
      .set('Authorization', 'Bearer verified')
      .set('X-DorkOS-Approval', 'approval-a')
      .send(EXECUTION)
      .expect(200);

    expect(response.body).toMatchObject({ logicalOperationId: 'logical-a', attemptCount: 1 });
    const principal = capabilityIdForTarget.mock.calls[0][0];
    expect(principal.claims).toEqual({
      kind: 'program',
      owner: OWNER,
      credentialId: 'credential-a',
    });
    expect(capabilityIdForTarget).toHaveBeenCalledWith(principal, {
      connectionId: 'connection-a',
      operationRevisionId: 'revision-a',
      arguments: { query: 'hello' },
    });
    expect(invoke).toHaveBeenCalledWith(
      'connectors.execute_write',
      expect.objectContaining({ operationRevisionId: 'revision-a' }),
      expect.objectContaining({
        serverPrincipal: principal,
        connectorAgentId: 'agent-a',
        connectorSurface: 'rest',
        approvalToken: 'approval-a',
      })
    );
  });

  it.each([
    ['Act', false],
    ['Full autonomy', true],
  ] as const)('hands the call its key’s level: %s', async (level, unasked) => {
    everyKeyReachesAll(PROGRAM_LEVELS[level]);
    try {
      for (const door of ['executions', 'cli/executions']) {
        invoke.mockClear();
        await request(fixtureTarget.mount(buildApp({ user: PROGRAM_USER })))
          .post(`/api/connectors/${door}`)
          .set('Authorization', 'Bearer verified')
          .send(EXECUTION)
          .expect(200);
        expect(invoke.mock.calls[0][2].keyWrites?.runsUnasked(), door).toBe(unasked);
      }
    } finally {
      installProgramReach(null);
    }
  });

  it('uses a server-owned CLI path for honest surface attribution', async () => {
    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/cli/executions')
      .set('Authorization', 'Bearer verified')
      .send(EXECUTION)
      .expect(200);

    expect(invoke.mock.calls[0][2]).toMatchObject({
      connectorAgentId: 'agent-a',
      connectorSurface: 'cli',
    });
  });

  it('refuses missing, invalid, and inherited agent credentials before any read or intent', async () => {
    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/executions')
      .send(EXECUTION)
      .expect(401)
      .expect((res) => {
        expect(res.headers['content-type']).toContain('application/problem+json');
        expect(res.body).toMatchObject({
          code: 'unauthenticated',
          detail: 'Use a verified API key to call this service.',
        });
        expect(res.body).not.toHaveProperty('error');
      });
    // A key that does not verify never reaches the route: the gate refuses it (DOR-5313).
    await request(fixtureTarget.mount(buildApp()))
      .get('/api/connectors/accessible?agentId=agent-a')
      .set('Authorization', 'Bearer invalid')
      .expect(401, { error: 'Unauthorized', code: 'AUTH_REQUIRED' });
    await request(fixtureTarget.mount(buildApp({ user: PROGRAM_USER })))
      .post('/api/connectors/executions')
      .set('Authorization', 'Bearer verified')
      .set('X-DorkOS-Agent', 'runtime-agent-token')
      .send(EXECUTION)
      .expect(403)
      .expect((res) =>
        expect(res.body).toMatchObject({
          code: 'forbidden',
          detail: 'Run this with an API key, outside an agent’s chat.',
        })
      );
    expect(capabilityIdForTarget).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(listConnections).not.toHaveBeenCalled();
  });

  it('pages accessible accounts and operations in their own order, each cursor bound to its list', async () => {
    const account = (connectionId: string) => ({ connectionId, label: connectionId });
    listConnections.mockResolvedValue({ connections: ['c1', 'c2', 'c3'].map(account) });
    listOperations.mockResolvedValue({
      connectionId: 'connection-a',
      operations: ['r1', 'r2', 'r3'].map((operationRevisionId) => ({ operationRevisionId })),
    });
    const app = fixtureTarget.mount(buildApp({ user: PROGRAM_USER }));
    const get = (url: string) => request(app).get(url).set('Authorization', 'Bearer verified');

    const first = await get('/api/connectors/accessible?agentId=agent-a&limit=2').expect(200);
    expect(first.body.connections).toEqual([account('c1'), account('c2')]);
    const second = await get(
      `/api/connectors/accessible?agentId=agent-a&limit=2&cursor=${first.body.nextCursor}`
    ).expect(200);
    expect(second.body).toEqual({ connections: [account('c3')], nextCursor: null });

    const ops = await get(
      '/api/connectors/accessible/connection-a/operations?agentId=agent-a&limit=2'
    ).expect(200);
    expect(ops.body.connectionId).toBe('connection-a');
    expect(ops.body.operations).toEqual([
      { operationRevisionId: 'r1' },
      { operationRevisionId: 'r2' },
    ]);
    const opsNext = await get(
      `/api/connectors/accessible/connection-a/operations?agentId=agent-a&limit=2&cursor=${ops.body.nextCursor}`
    ).expect(200);
    expect(opsNext.body.operations).toEqual([{ operationRevisionId: 'r3' }]);

    // Another agent's cursor, and the accounts list's cursor on operations, are refused.
    for (const url of [
      `/api/connectors/accessible?agentId=agent-b&cursor=${first.body.nextCursor}`,
      `/api/connectors/accessible/connection-a/operations?agentId=agent-a&cursor=${first.body.nextCursor}`,
    ]) {
      await get(url)
        .expect(400)
        .expect((res) => expect(res.body.code).toBe('invalid_request'));
    }
  });

  it('rejects program owner/session selectors and missing named agents', async () => {
    const agent = request(fixtureTarget.mount(buildApp({ user: PROGRAM_USER })))
      .post('/api/connectors/executions')
      .set('Authorization', 'Bearer verified');
    await agent.send({ ...EXECUTION, ownerId: 'foreign-owner' }).expect(400);
    await request(fixtureTarget.mount(buildApp({ user: PROGRAM_USER })))
      .post('/api/connectors/executions')
      .set('Authorization', 'Bearer verified')
      .send({
        connectionId: 'connection-a',
        operationRevisionId: 'revision-a',
        arguments: {},
        sessionId: 'session-a',
      })
      .expect(400);
    expect(capabilityIdForTarget).not.toHaveBeenCalled();
  });

  it('keeps program agent usage separate from cookie-authenticated operator usage', async () => {
    await request(fixtureTarget.mount(buildApp({ user: PROGRAM_USER })))
      .get('/api/connectors/usage/agent?agentId=agent-a&limit=10')
      .set('Authorization', 'Bearer verified')
      .expect(200, { items: [] });
    expect(listAgentUsage).toHaveBeenCalledWith(OWNER, 'agent-a', {
      agentId: 'agent-a',
      limit: 10,
    });

    await request(
      fixtureTarget.mount(buildApp({ user: { userId: 'user-a', credential: 'cookie' } }))
    )
      .get('/api/connectors/usage/operator?connectionId=connection-a')
      .set('Origin', 'http://localhost:4242')
      .expect(200, { items: [] });
    expect(listOperatorUsage).toHaveBeenCalledWith(OWNER, {
      connectionId: 'connection-a',
    });
    // The app asks for the most the door gives, so the two share one number.
    for (const [limit, status] of [
      [CONNECTOR_USAGE_LIMIT_MAX, 200],
      [CONNECTOR_USAGE_LIMIT_MAX + 1, 400],
    ]) {
      await request(
        fixtureTarget.mount(buildApp({ user: { userId: 'user-a', credential: 'cookie' } }))
      )
        .get(`/api/connectors/usage/operator?connectionId=connection-a&limit=${limit}`)
        .set('Origin', 'http://localhost:4242')
        .expect(status!);
    }

    await request(fixtureTarget.mount(buildApp({ user: PROGRAM_USER })))
      .get('/api/connectors/usage/operator')
      .set('Authorization', 'Bearer verified')
      .expect(403);
  });

  it('answers a refused managed-cloud call honestly instead of falling through to a 500', async () => {
    listAgentUsage.mockRejectedValueOnce(
      new ManagedConnectorCloudError('permission_upgrade_required', { status: 403 })
    );
    const response = await request(fixtureTarget.mount(buildApp({ user: PROGRAM_USER })))
      .get('/api/connectors/usage/agent?agentId=agent-a&limit=10')
      .set('Authorization', 'Bearer verified')
      .expect(401);
    expect(response.body.code).toBe('cloud_link_required');
  });

  it('fails closed for every public connector route when migration recovery is incomplete', async () => {
    const app = fixtureTarget.mount(buildApp({ user: PROGRAM_USER, migrationFailed: true }));
    await request(app)
      .post('/api/connectors/executions')
      .set('Authorization', 'Bearer verified')
      .send(EXECUTION)
      .expect(503);
    await request(app)
      .get('/api/connectors/accessible?agentId=agent-a')
      .set('Authorization', 'Bearer verified')
      .expect(503);
    expect(capabilityIdForTarget).not.toHaveBeenCalled();
    expect(listConnections).not.toHaveBeenCalled();
  });
});
