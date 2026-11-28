/** Caller classification and owner omission tests for connector management routes. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations } from '@dorkos/db';
import { initAuth } from '../../services/core/auth/index.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { getStaticLocalOrigins } from '../../lib/trusted-origins.js';
import { createConnectorManagementRoutes } from '../connector-management.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { withOwnerDoors } from './connector-owner-doors.js';
import { ConnectorSubscriptionError } from '../../services/connectors/events/subscription-store.js';
import { ConnectorAgentRequestError } from '../../services/connectors/agent-request-service.js';
import { ConnectorGrantExclusionError } from '../../services/connectors/access/grant-exclusions.js';
import { ManagedConnectorCloudError } from '../../services/core/auth/cloud-link-client.js';
import { ApiError } from '../../../../../packages/cli/src/lib/api-client.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const fixtureTarget = swappableServer();
/**
 * This server's own loopback origin: the chain's CORS lets it through, and the
 * routes' injected trusted list does not name it, so the routes' own origin
 * bar is the one that answers.
 */
const CORS_ONLY_ORIGIN = getStaticLocalOrigins().find((origin) =>
  origin.startsWith('http://127.0.0.1')
)!;

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting from a real config store: off, as on a fresh
// install. The routes' own login lookup is injected per case.
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-connector-management-'));
beforeAll(() => {
  initConfigManager(configDir);
});
afterAll(() => {
  fs.rmSync(configDir, { recursive: true, force: true });
});

describe('connector management routes', () => {
  const reviews = {
    create: vi.fn(),
    get: vi.fn(),
    getProgramStatus: vi.fn(),
    list: vi.fn(),
    resolve: vi.fn(),
  };
  const reconciliation = {
    preview: vi.fn(),
    apply: vi.fn(),
    revokeEveryAgent: vi.fn(),
  };
  const exclusions = {
    list: vi.fn(),
    leaveOut: vi.fn(),
    letBackIn: vi.fn(),
  };
  const agentRequests = {
    listForOwner: vi.fn(),
    getForOwner: vi.fn(),
    resolve: vi.fn(),
    startAuthentication: vi.fn(),
    pollAuthentication: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    reviews.create.mockReturnValue({ reviewRequestId: 'review-a' });
    reviews.get.mockReturnValue({ reviewRequestId: 'review-a' });
    reviews.getProgramStatus.mockReturnValue({
      reviewRequestId: 'review-a',
      reviewUrl: '/connections?review=review-a',
      state: 'pending',
      expiresAt: '2026-09-06T12:15:00.000Z',
    });
    reviews.list.mockReturnValue([]);
    reviews.resolve.mockResolvedValue({ review: { reviewRequestId: 'review-a' } });
    reconciliation.preview.mockResolvedValue({ previewId: 'preview-a' });
    reconciliation.apply.mockResolvedValue({ connectionId: 'connection-a' });
    reconciliation.revokeEveryAgent.mockResolvedValue({
      connectionId: 'connection-a',
      revokedCount: 2,
    });
    exclusions.list.mockReturnValue([]);
    exclusions.leaveOut.mockResolvedValue({
      connectionId: 'connection-a',
      agentId: 'agent-a',
      excluded: true,
      changed: true,
    });
    exclusions.letBackIn.mockResolvedValue({
      connectionId: 'connection-a',
      agentId: 'agent-a',
      excluded: false,
      changed: true,
    });
    agentRequests.listForOwner.mockReturnValue([]);
    agentRequests.getForOwner.mockReturnValue({ requestId: 'request-a' });
    agentRequests.resolve.mockResolvedValue({ requestId: 'request-a', status: 'denied' });
    agentRequests.startAuthentication.mockResolvedValue({
      flowId: 'flow-a',
      providerInstanceId: 'provider-a',
      toolkit: 'gmail',
      state: 'starting',
      createdAt: '2026-09-07T12:00:00.000Z',
      expiresAt: '2026-09-07T12:15:00.000Z',
    });
    agentRequests.pollAuthentication.mockResolvedValue({
      flowId: 'flow-a',
      providerInstanceId: 'provider-a',
      toolkit: 'gmail',
      state: 'failed',
      reason: 'Sign-in was not completed.',
      createdAt: '2026-09-07T12:00:00.000Z',
      expiresAt: '2026-09-07T12:15:00.000Z',
    });
  });

  function buildApp(
    options: {
      user?: RequestUser;
      verifyUser?: RequestUser | null;
      loginEnabled?: boolean;
      migrationFailed?: boolean;
      ownerUnavailable?: boolean;
      /** The account that owns this install; `user-a` unless a test says otherwise. */
      ownerUserId?: string;
      /** Who approved which request, as the ledger answers by request. */
      agentApprovals?: (requestId: string) => { approvedBy?: never };
    } = {}
  ) {
    return honoGroupListener(
      withOwnerDoors(createConnectorManagementRoutes, {
        registry: {
          migrationHealth: () =>
            options.migrationFailed
              ? { status: 'migration_failed', error: 'connector migration failed' }
              : { status: 'ready', migrated: false },
        },
        reviews,
        reconciliation,
        exclusions,
        agentRequests,
        ...(options.agentApprovals ? { agentApprovals: options.agentApprovals } : {}),
        resolveOwner: () => (options.ownerUnavailable ? undefined : OWNER),
        loginEnabled: () => options.loginEnabled ?? false,
        trustedOrigins: () => ['http://localhost:4242'],
        verifyUser: async () => options.verifyUser ?? null,
        isAccountOwner: (user) => user?.userId === (options.ownerUserId ?? 'user-a'),
      }),
      {
        before: async (c, next) => {
          if (options.user) c.set('user', options.user);
          await next();
        },
      }
    );
  }

  it('keeps agent service requests behind the owner boundary and forwards exact decisions', async () => {
    const app = fixtureTarget.mount(buildApp());
    await request(app)
      .get('/api/connectors/agent-requests?state=pending')
      .expect(200, { requests: [], nextCursor: null });
    expect(agentRequests.listForOwner).toHaveBeenCalledWith(OWNER, 'pending', undefined);

    await request(app)
      .post('/api/connectors/agent-requests/request%2Fa/decision')
      .send({ decision: 'denied' })
      .expect(200, { requestId: 'request-a', status: 'denied' });
    expect(agentRequests.resolve).toHaveBeenCalledWith(
      OWNER,
      'request/a',
      { decision: 'denied' },
      expect.any(AbortSignal)
    );

    await request(app)
      .get('/api/connectors/agent-requests')
      .set('Authorization', 'Bearer machine')
      .expect(403);
    expect(agentRequests.listForOwner).toHaveBeenCalledTimes(1);
  });

  // Security M1 on #3575: the owner's request items carry who approved them, read by request.
  it('adds who approved each request to the owner’s list and to one request', async () => {
    const approvedBy = { agentId: 'pm', displayName: 'PM', approvedAt: '2026-11-09T01:00:00.000Z' };
    const rows = ['request-a', 'b'].map((requestId, i) => ({ requestId, createdAt: `${9 - i}` }));
    agentRequests.listForOwner.mockReturnValue(rows);
    const app = fixtureTarget.mount(
      buildApp({
        agentApprovals: (requestId) =>
          (requestId === 'request-a' ? { approvedBy } : {}) as { approvedBy?: never },
      })
    );
    await request(app)
      .get('/api/connectors/agent-requests')
      .expect(200, { requests: [{ ...rows[0], approvedBy }, rows[1]], nextCursor: null });
    await request(app)
      .get('/api/connectors/agent-requests/request-a')
      .expect(200, { requestId: 'request-a', approvedBy });
  });

  it("narrows agent requests to one conversation's session for its chat cards", async () => {
    const app = fixtureTarget.mount(buildApp());
    await request(app)
      .get('/api/connectors/agent-requests?sessionId=session-a')
      .expect(200, { requests: [], nextCursor: null });
    expect(agentRequests.listForOwner).toHaveBeenCalledWith(OWNER, undefined, 'session-a');

    await request(app).get('/api/connectors/agent-requests?sessionId=').expect(400);
  });

  it('forwards a decision that answers with the access the agent already holds', async () => {
    const app = fixtureTarget.mount(buildApp());
    await request(app)
      .post('/api/connectors/agent-requests/request-a/decision')
      .send({ decision: 'current_access', connectionId: 'connection-a' })
      .expect(200);
    expect(agentRequests.resolve).toHaveBeenCalledWith(
      OWNER,
      'request-a',
      { decision: 'current_access', connectionId: 'connection-a', eventScopes: [] },
      expect.any(AbortSignal)
    );

    await request(app)
      .post('/api/connectors/agent-requests/request-a/decision')
      .send({
        decision: 'current_access',
        connectionId: 'connection-a',
        operationRevisionIds: ['x'],
      })
      .expect(400);
  });

  it('answers a refused update choice honestly instead of as a server failure', async () => {
    const app = fixtureTarget.mount(buildApp());
    agentRequests.resolve.mockRejectedValueOnce(new ConnectorSubscriptionError('review_conflict'));
    const conflict = await request(app)
      .post('/api/connectors/agent-requests/request-a/decision')
      .send({ decision: 'current_access', connectionId: 'connection-a' })
      .expect(412);
    expect(conflict.headers['content-type']).toContain('application/problem+json');
    expect(conflict.body).toMatchObject({
      code: 'updates_changed',
      detail: 'Those updates changed while you chose them. Pick them again.',
    });
    expect(conflict.body).not.toHaveProperty('error');

    agentRequests.resolve.mockRejectedValueOnce(
      new ConnectorSubscriptionError('destination_unavailable')
    );
    const refused = await request(app)
      .post('/api/connectors/agent-requests/request-a/decision')
      .send({ decision: 'current_access', connectionId: 'connection-a' })
      .expect(409);
    expect(refused.body.code).toBe('destination_unavailable');
  });

  // The card tells these apart by code alone (review on DOR-4979).
  it.each([
    ['request_open_elsewhere', 409, 'request_open_elsewhere'],
    ['event_selection_unavailable', 503, 'updates_unavailable'],
    ['selection_invalid', 409, 'conflict'],
  ] as const)('answers an agent request %s as %i %s', async (code, status, problemCode) => {
    const app = fixtureTarget.mount(buildApp());
    agentRequests.resolve.mockRejectedValueOnce(
      new ConnectorAgentRequestError(code, 'private words')
    );
    const res = await request(app)
      .post('/api/connectors/agent-requests/request-a/decision')
      .send({ decision: 'current_access', connectionId: 'connection-a' })
      .expect(status);
    expect(res.body.code).toBe(problemCode);
    expect(JSON.stringify(res.body)).not.toContain('private words');
  });

  it('keeps request authentication behind the owner and exact request boundary', async () => {
    const app = fixtureTarget.mount(buildApp());
    await request(app)
      .post('/api/connectors/agent-requests/request%2Fa/authentication-flows')
      .send({ providerInstanceId: 'provider-a', label: 'Work mail' })
      .expect(201);
    expect(agentRequests.startAuthentication).toHaveBeenCalledWith(OWNER, 'request/a', {
      providerInstanceId: 'provider-a',
      label: 'Work mail',
    });

    await request(app)
      .get('/api/connectors/agent-requests/request%2Fa/authentication-flows/flow%2Fa')
      .expect(200);
    expect(agentRequests.pollAuthentication).toHaveBeenCalledWith(OWNER, 'request/a', 'flow/a');

    await request(app)
      .post('/api/connectors/agent-requests/request-a/authentication-flows')
      .send({ providerInstanceId: 'provider-a', toolkit: 'other-service' })
      .expect(400);
    expect(agentRequests.startAuthentication).toHaveBeenCalledTimes(1);

    await request(app)
      .get('/api/connectors/agent-requests/request-a/authentication-flows/flow-a')
      .set('Authorization', 'Bearer machine')
      .expect(403);
    expect(agentRequests.pollAuthentication).toHaveBeenCalledTimes(1);
  });

  it('classifies a verified API key as a program and binds the stable credential id', async () => {
    const response = await request(
      fixtureTarget.mount(
        buildApp({
          user: { userId: 'user-a', credential: 'api-key', credentialId: 'credential-a' },
          loginEnabled: true,
        })
      )
    )
      .post('/api/connectors/reviews')
      .set('Authorization', 'Bearer verified')
      .send({
        action: { version: 1, kind: 'pause', connectionId: 'connection-a' },
        idempotencyKey: 'pause-a',
      });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      reviewRequestId: 'review-a',
      reviewUrl: '/connections?review=review-a',
      state: 'pending',
      expiresAt: '2026-09-06T12:15:00.000Z',
    });
    expect(response.body).not.toHaveProperty('context');
    expect(response.body).not.toHaveProperty('action');
    expect(reviews.create).toHaveBeenCalledWith(
      { kind: 'program', requesterId: 'credential-a', owner: OWNER },
      expect.objectContaining({ idempotencyKey: 'pause-a' })
    );
  });

  it('verifies login-off API keys and returns only their requester-bound status', async () => {
    const program = {
      userId: 'user-a',
      credential: 'api-key',
      credentialId: 'credential-a',
    } as const;
    const app = fixtureTarget.mount(buildApp({ verifyUser: program }));
    await request(app)
      .post('/api/connectors/reviews')
      .set('Authorization', 'Bearer verified-login-off')
      .send({
        action: { version: 1, kind: 'pause', connectionId: 'connection-a' },
        idempotencyKey: 'pause-a',
      })
      .expect(201);
    await request(app)
      .get('/api/connectors/program/reviews/review-a')
      .set('Authorization', 'Bearer verified-login-off')
      .expect(200, {
        reviewRequestId: 'review-a',
        reviewUrl: '/connections?review=review-a',
        state: 'pending',
        expiresAt: '2026-09-06T12:15:00.000Z',
      });
    expect(reviews.getProgramStatus).toHaveBeenLastCalledWith(
      { kind: 'program', requesterId: 'credential-a', owner: OWNER },
      'review-a'
    );
  });

  it('refuses invalid and agent-bearing program status calls before reading a review', async () => {
    await request(fixtureTarget.mount(buildApp()))
      .get('/api/connectors/program/reviews/review-a')
      .expect(401)
      .expect((res) =>
        expect(res.body).toMatchObject({
          code: 'unauthenticated',
          detail: 'Use a verified API key to ask for an account change.',
        })
      );
    await request(fixtureTarget.mount(buildApp()))
      .get('/api/connectors/program/reviews/review-a')
      .set('Authorization', 'Bearer invalid')
      .expect(401);
    await request(
      fixtureTarget.mount(
        buildApp({
          verifyUser: {
            userId: 'user-a',
            credential: 'api-key',
            credentialId: 'credential-a',
          },
        })
      )
    )
      .get('/api/connectors/program/reviews/review-a')
      .set('Authorization', 'Bearer verified')
      .set('X-DorkOS-Agent', 'runtime-agent-token')
      .expect(403);
    expect(reviews.getProgramStatus).not.toHaveBeenCalled();
  });

  it('does not let a program or agent reach owner review and reconciliation methods', async () => {
    const program = fixtureTarget.mount(
      buildApp({
        user: { userId: 'user-a', credential: 'api-key', credentialId: 'credential-a' },
        loginEnabled: true,
      })
    );
    await request(program)
      .get('/api/connectors/reviews')
      .set('Authorization', 'Bearer verified')
      .expect(403);
    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/reconciliation/previews')
      .set('X-DorkOS-Agent', 'agent-a')
      .send({ connectionId: 'connection-a' })
      .expect(403);
    expect(reviews.list).not.toHaveBeenCalled();
    expect(reconciliation.preview).not.toHaveBeenCalled();
  });

  it('lets only a person widen a named agent to Read and write', async () => {
    const app = fixtureTarget.mount(
      buildApp({
        user: { userId: 'user-a', credential: 'cookie' },
        loginEnabled: true,
      })
    );
    const body = {
      previewId: 'preview-a',
      grants: [
        { agentId: 'agent-a', operationRevisionIds: ['read-v1', 'write-v1'], level: 'read-write' },
      ],
    };
    for (const [header, value] of [
      ['X-DorkOS-Agent', 'agent-a'],
      ['Authorization', 'Bearer machine'],
      ['x-dorkos-approval', 'approval-token'],
    ]) {
      await request(app)
        .post('/api/connectors/reconciliation/revisions')
        .set(header!, value!)
        .send(body)
        .expect(403);
    }
    expect(reconciliation.apply).not.toHaveBeenCalled();
    // The owner's own widen waits for them to confirm it's them, proven with a real
    // sign-in in connector-management-step-up.test.ts (DOR-4355).
  });

  it('lets only the owner turn on "every agent" (ADR 260926-192625)', async () => {
    const body = {
      previewId: 'preview-a',
      grants: [],
      everyAgent: { operationRevisionIds: ['read-v1'] },
    };
    const program = fixtureTarget.mount(
      buildApp({
        user: { userId: 'user-a', credential: 'api-key', credentialId: 'credential-a' },
        loginEnabled: true,
      })
    );
    await request(program)
      .post('/api/connectors/reconciliation/revisions')
      .set('Authorization', 'Bearer verified')
      .send(body)
      .expect(403);
    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/reconciliation/revisions')
      .set('X-DorkOS-Agent', 'agent-a')
      .send(body)
      .expect(403);
    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/reconciliation/revisions')
      .set('x-dorkos-approval', 'approval-token')
      .send(body)
      .expect(403);
    // A review is the path an agent or program can start; it has no every-agent action.
    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/reviews')
      .send({
        action: {
          version: 1,
          kind: 'set_every_agent_access',
          connectionId: 'connection-a',
          operationRevisionIds: ['read-v1'],
        },
        idempotencyKey: 'every-agent-a',
      })
      .expect(400);
    expect(reconciliation.apply).not.toHaveBeenCalled();
    expect(reviews.create).not.toHaveBeenCalled();

    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/reconciliation/revisions')
      .send(body)
      .expect(200);
    // A save that turns access on is never sent as only taking access away.
    expect(reconciliation.apply).toHaveBeenCalledWith(OWNER, body, expect.any(AbortSignal), {
      onlyNarrowing: false,
    });
  });

  it('lets only the owner stop sharing with every agent, with no preview', async () => {
    await request(fixtureTarget.mount(buildApp()))
      .delete('/api/connectors/connections/connection-a/every-agent')
      .set('X-DorkOS-Agent', 'agent-a')
      .expect(403);
    await request(
      fixtureTarget.mount(
        buildApp({
          user: { userId: 'user-a', credential: 'api-key', credentialId: 'credential-a' },
          loginEnabled: true,
        })
      )
    )
      .delete('/api/connectors/connections/connection-a/every-agent')
      .set('Authorization', 'Bearer verified')
      .expect(403);
    expect(reconciliation.revokeEveryAgent).not.toHaveBeenCalled();

    await request(fixtureTarget.mount(buildApp()))
      .delete('/api/connectors/connections/connection-a/every-agent')
      .expect(200, { connectionId: 'connection-a', revokedCount: 2 });
    expect(reconciliation.revokeEveryAgent).toHaveBeenCalledWith(OWNER, 'connection-a');
  });

  // DOR-3961 term X2: only a person sets or lifts an exclusion here. An agent
  // (even the excluded one) and a program holding an API key are refused.
  it.each([
    ['leave an agent out', 'put'],
    ['let an agent back in', 'delete'],
  ] as const)('lets only the owner %s of an every-agent share', async (_name, method) => {
    const url = '/api/connectors/connections/connection-a/exclusions/agent-a';
    await request(fixtureTarget.mount(buildApp()))
      [method](url)
      .set('X-DorkOS-Agent', 'agent-a')
      .expect(403);
    await request(fixtureTarget.mount(buildApp()))
      [method](url)
      .set('x-dorkos-approval', 'approval-token')
      .expect(403);
    await request(
      fixtureTarget.mount(
        buildApp({
          user: { userId: 'user-a', credential: 'api-key', credentialId: 'credential-a' },
          loginEnabled: true,
        })
      )
    )
      [method](url)
      .set('Authorization', 'Bearer verified')
      .expect(403);
    await request(
      fixtureTarget.mount(
        buildApp({ user: { userId: 'user-b', credential: 'cookie' }, loginEnabled: true })
      )
    )
      [method](url)
      .set('Origin', 'http://localhost:4242')
      .expect(403);
    expect(exclusions.leaveOut).not.toHaveBeenCalled();
    expect(exclusions.letBackIn).not.toHaveBeenCalled();

    const ok = await request(fixtureTarget.mount(buildApp()))[method](url).expect(200);
    expect(ok.body).toMatchObject({ connectionId: 'connection-a', agentId: 'agent-a' });
    const called = method === 'put' ? exclusions.leaveOut : exclusions.letBackIn;
    expect(called).toHaveBeenCalledWith(OWNER, 'connection-a', 'agent-a');
  });

  it('lists exclusions for the owner only, and answers a missing connection with 404', async () => {
    await request(fixtureTarget.mount(buildApp()))
      .get('/api/connectors/connections/connection-a/exclusions')
      .set('X-DorkOS-Agent', 'agent-a')
      .expect(403);
    expect(exclusions.list).not.toHaveBeenCalled();
    await request(fixtureTarget.mount(buildApp()))
      .get('/api/connectors/connections/connection-a/exclusions')
      .expect(200, { connectionId: 'connection-a', exclusions: [], nextCursor: null });

    exclusions.leaveOut.mockRejectedValueOnce(
      new ConnectorGrantExclusionError('connection_not_found', 'Connection not found.')
    );
    await request(fixtureTarget.mount(buildApp()))
      .put('/api/connectors/connections/connection-b/exclusions/agent-a')
      .expect(404)
      .expect((res) => expect(res.body.code).toBe('not_found'));
  });

  it('answers a refused managed-cloud call behind a preview honestly instead of a 500', async () => {
    const expected: Array<
      [ConstructorParameters<typeof ManagedConnectorCloudError>[0], number, string]
    > = [
      ['unauthorized', 401, 'cloud_link_required'],
      ['permission_upgrade_required', 401, 'cloud_link_required'],
      ['unavailable', 503, 'cloud_unavailable'],
      ['network_error', 503, 'cloud_unavailable'],
      ['request_failed', 502, 'cloud_refused'],
      ['invalid_response', 502, 'cloud_refused'],
      ['not_found', 502, 'cloud_refused'],
      ['conflict', 502, 'cloud_refused'],
    ];
    for (const [code, status, routeCode] of expected) {
      reconciliation.preview.mockRejectedValueOnce(new ManagedConnectorCloudError(code));
      const response = await request(fixtureTarget.mount(buildApp()))
        .post('/api/connectors/reconciliation/previews')
        .send({ connectionId: 'connection-a' })
        .expect(status);
      expect(response.body.code).toBe(routeCode);
    }
  });

  it('allows owner decisions from the app without accepting owner selectors', async () => {
    const list = await request(fixtureTarget.mount(buildApp()))
      .get('/api/connectors/reviews?state=pending')
      .expect(200);
    expect(list.body).toEqual({ reviews: [], nextCursor: null });
    expect(reviews.list).toHaveBeenCalledWith(OWNER, 'pending');

    const response = await request(
      fixtureTarget.mount(
        buildApp({
          user: { userId: 'user-a', credential: 'cookie' },
          loginEnabled: true,
        })
      )
    )
      .post('/api/connectors/reviews/review-a/decision')
      .set('Origin', 'http://localhost:4242')
      .send({ decision: 'denied' });
    // A denial answers at once; an approval waits for the owner to confirm it's them
    // (connector-management-step-up.test.ts, DOR-4355).
    expect(response.status).toBe(200);
    expect(reviews.resolve).toHaveBeenCalledWith(OWNER, 'review-a', { decision: 'denied' });

    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/reconciliation/revisions')
      .send({
        previewId: 'preview-a',
        grants: [],
        ownerId: 'foreign-owner',
      })
      .expect(400);
    expect(reconciliation.apply).not.toHaveBeenCalled();
  });

  // Connections reach their apps through this computer's DorkOS account, so
  // with login on they are the owner's alone (DOR-2678).
  describe('with login on, the owner of this DorkOS alone', () => {
    const member = { userId: 'user-b', credential: 'cookie' } as const;

    it.each([
      [
        'decide a review',
        'post',
        '/api/connectors/reviews/review-a/decision',
        { decision: 'approved' },
      ],
      [
        'decide an agent request',
        'post',
        '/api/connectors/agent-requests/request-a/decision',
        { decision: 'denied' },
      ],
      [
        'preview a grant change',
        'post',
        '/api/connectors/reconciliation/previews',
        { connectionId: 'connection-a' },
      ],
      [
        'apply a grant change',
        'post',
        '/api/connectors/reconciliation/revisions',
        { previewId: 'preview-a', grants: [] },
      ],
      [
        'revoke every agent',
        'delete',
        '/api/connectors/connections/connection-a/every-agent',
        undefined,
      ],
      ['list reviews', 'get', '/api/connectors/reviews', undefined],
    ] as const)('refuses a signed-in non-owner trying to %s', async (_name, method, url, body) => {
      const app = fixtureTarget.mount(buildApp({ user: member, loginEnabled: true }));
      const call = request(app)[method](url).set('Origin', 'http://localhost:4242');
      const res = await (body === undefined ? call : call.send(body)).expect(403);
      expect(res.body).toMatchObject({
        code: 'owner_only',
        detail: 'Only the owner of this DorkOS can manage the connections on its DorkOS account.',
      });
      expect(reviews.resolve).not.toHaveBeenCalled();
      expect(agentRequests.resolve).not.toHaveBeenCalled();
      expect(reconciliation.preview).not.toHaveBeenCalled();
      expect(reconciliation.apply).not.toHaveBeenCalled();
      expect(reconciliation.revokeEveryAgent).not.toHaveBeenCalled();
      expect(reviews.list).not.toHaveBeenCalled();
    });

    it('lets the owner signed in to the app revoke every agent', async () => {
      const app = fixtureTarget.mount(
        buildApp({ user: { userId: 'user-a', credential: 'cookie' }, loginEnabled: true })
      );
      await request(app)
        .delete('/api/connectors/connections/connection-a/every-agent')
        .set('Origin', 'http://localhost:4242')
        .expect(200);
      expect(reconciliation.revokeEveryAgent).toHaveBeenCalled();
    });

    it('with login off, lets the person at this computer through whoever is signed in', async () => {
      const app = fixtureTarget.mount(buildApp({ user: member }));
      await request(app).delete('/api/connectors/connections/connection-a/every-agent').expect(200);
      expect(reconciliation.revokeEveryAgent).toHaveBeenCalled();
    });
  });

  it('rejects a missing program credential id and an untrusted browser origin', async () => {
    await request(
      fixtureTarget.mount(
        buildApp({
          user: { userId: 'user-a', credential: 'api-key' },
          loginEnabled: true,
        })
      )
    )
      .post('/api/connectors/reviews')
      .set('Authorization', 'Bearer verified')
      .send({
        action: { version: 1, kind: 'pause', connectionId: 'connection-a' },
        idempotencyKey: 'pause-a',
      })
      .expect(401);
    await request(fixtureTarget.mount(buildApp()))
      .get('/api/connectors/reviews')
      .set('Origin', CORS_ONLY_ORIGIN)
      .expect(403);
    // A page on a foreign origin never reaches the route: the chain's CORS refuses it.
    await request(fixtureTarget.mount(buildApp()))
      .get('/api/connectors/reviews')
      .set('Origin', 'https://evil.example')
      .expect(403);
    expect(reviews.create).not.toHaveBeenCalled();
    expect(reviews.list).not.toHaveBeenCalled();
  });

  // DOR-3979: the person-only exclusion routes refuse a page on another origin,
  // both the chain's CORS (foreign) and the routes' own origin bar (CORS-only).
  it.each([
    ['get', '/api/connectors/connections/connection-a/exclusions'],
    ['put', '/api/connectors/connections/connection-a/exclusions/agent-a'],
    ['delete', '/api/connectors/connections/connection-a/exclusions/agent-a'],
  ] as const)('refuses an untrusted Origin on %s %s', async (method, url) => {
    for (const origin of ['https://evil.example', CORS_ONLY_ORIGIN]) {
      await request(fixtureTarget.mount(buildApp()))[method](url).set('Origin', origin).expect(403);
    }
    expect(exclusions.list).not.toHaveBeenCalled();
    expect(exclusions.leaveOut).not.toHaveBeenCalled();
    expect(exclusions.letBackIn).not.toHaveBeenCalled();
  });

  it('refuses invalid bearer and approval-token signals before creating a review', async () => {
    const body = {
      action: { version: 1, kind: 'pause', connectionId: 'connection-a' },
      idempotencyKey: 'pause-a',
    };
    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/reviews')
      .set('Authorization', 'Bearer invalid')
      .send(body)
      .expect(401);
    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/reviews')
      .set('x-dorkos-approval', 'approval-token')
      .send(body)
      .expect(403);
    expect(reviews.create).not.toHaveBeenCalled();
  });

  it('puts every owner-action explanation in the field the CLI displays', async () => {
    const app = fixtureTarget.mount(buildApp());
    const reviewInput = {
      action: { version: 1, kind: 'pause', connectionId: 'connection-a' },
      idempotencyKey: 'pause-a',
    };
    const cases = [
      {
        response: await request(app)
          .post('/api/connectors/reviews')
          .set('Origin', CORS_ONLY_ORIGIN)
          .send(reviewInput),
        status: 403,
        code: 'origin_not_allowed',
        explanation: 'Open this account action from the DorkOS app.',
      },
      {
        response: await request(app)
          .post('/api/connectors/reviews')
          .set('x-dorkos-approval', 'approval-token')
          .send(reviewInput),
        status: 403,
        code: 'person_only',
        explanation: 'Agents and approval tokens can’t make account decisions.',
      },
      {
        response: await request(app).get('/api/connectors/reviews').set('Origin', CORS_ONLY_ORIGIN),
        status: 403,
        code: 'origin_not_allowed',
        explanation: 'Open this account action from the DorkOS app.',
      },
      {
        response: await request(app)
          .get('/api/connectors/reviews')
          .set('Authorization', 'Bearer program-key'),
        status: 403,
        code: 'person_only',
        explanation: 'Programs and agents can’t make account decisions.',
      },
      {
        response: await request(fixtureTarget.mount(buildApp({ loginEnabled: true }))).get(
          '/api/connectors/reviews'
        ),
        status: 403,
        code: 'person_only',
        explanation: 'Sign in to the DorkOS app to make this decision.',
      },
      {
        response: await request(fixtureTarget.mount(buildApp({ ownerUnavailable: true }))).get(
          '/api/connectors/reviews'
        ),
        status: 401,
        code: 'unauthenticated',
        explanation: 'DorkOS couldn’t confirm who owns this account.',
      },
      {
        response: await request(app)
          .post('/api/connectors/reviews')
          .set('Authorization', 'Bearer invalid')
          .send(reviewInput),
        status: 401,
        code: 'unauthenticated',
        explanation: 'Use a verified API key to ask for an account change.',
      },
      {
        response: await request(
          fixtureTarget.mount(
            buildApp({
              verifyUser: {
                userId: 'user-a',
                credential: 'api-key',
                credentialId: 'credential-a',
              },
              ownerUnavailable: true,
            })
          )
        )
          .post('/api/connectors/reviews')
          .set('Authorization', 'Bearer verified')
          .send(reviewInput),
        status: 401,
        code: 'unauthenticated',
        explanation: 'DorkOS couldn’t confirm who owns this account.',
      },
      {
        response: await request(
          fixtureTarget.mount(
            buildApp({ user: { userId: 'user-a', credential: 'api-key' }, loginEnabled: true })
          )
        )
          .post('/api/connectors/reviews')
          .send(reviewInput),
        status: 401,
        code: 'unauthenticated',
        explanation: 'Use a verified API key to ask for an account change.',
      },
      {
        response: await request(app).get('/api/connectors/program/reviews/review-a'),
        status: 401,
        code: 'unauthenticated',
        explanation: 'Use a verified API key to ask for an account change.',
      },
    ];

    for (const { response, status, code, explanation } of cases) {
      expect(response.status).toBe(status);
      expect(response.headers['content-type']).toContain('application/problem+json');
      expect(response.body).toMatchObject({ status, code, detail: explanation });
      expect(response.body).not.toHaveProperty('error');
      expect(new ApiError(response.status, response.body).message).toBe(explanation);
    }
  });

  it('fails closed before every management route when connector migration failed', async () => {
    await request(fixtureTarget.mount(buildApp({ migrationFailed: true })))
      .post('/api/connectors/reviews')
      .send({
        action: { version: 1, kind: 'pause', connectionId: 'connection-a' },
        idempotencyKey: 'pause-a',
      })
      .expect(503)
      .expect((res) => {
        expect(res.body.code).toBe('temporarily_unavailable');
        // The failed step stays in the log, never in the answer.
        expect(JSON.stringify(res.body)).not.toContain('connector migration failed');
      });
    await request(fixtureTarget.mount(buildApp({ migrationFailed: true })))
      .post('/api/connectors/reconciliation/previews')
      .send({ connectionId: 'connection-a' })
      .expect(503);
    expect(reviews.create).not.toHaveBeenCalled();
    expect(reconciliation.preview).not.toHaveBeenCalled();
  });

  it('binds login-off review requests to a real current Better Auth API key', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-connector-review-auth-'));
    try {
      initConfigManager(tmpDir);
      const db = createDb(path.join(tmpDir, 'review-auth.db'));
      runMigrations(db);
      const auth = initAuth(db, tmpDir);
      const created = await auth.api.createApiKey({
        body: { userId: 'owner-user', name: 'connector-review' },
      });
      const app = honoGroupListener({
        path: '/api/connectors',
        routes: createConnectorManagementRoutes({
          registry: { migrationHealth: () => ({ status: 'ready', migrated: false }) },
          reviews,
          reconciliation,
          agentRequests,
          resolveOwner: (user) => (user ? { kind: 'user', userId: user.userId } : undefined),
          loginEnabled: () => false,
          trustedOrigins: () => ['http://localhost:4242'],
        }),
      });

      await request(fixtureTarget.mount(app))
        .post('/api/connectors/reviews')
        .set('Authorization', `Bearer ${created.key}`)
        .send({
          action: { version: 1, kind: 'pause', connectionId: 'connection-a' },
          idempotencyKey: 'real-key',
        })
        .expect(201);
      expect(reviews.create).toHaveBeenCalledWith(
        {
          kind: 'program',
          requesterId: created.id,
          owner: { kind: 'user', userId: 'owner-user' },
        },
        expect.objectContaining({ idempotencyKey: 'real-key' })
      );

      reviews.getProgramStatus.mockClear();
      db.$client.prepare('UPDATE apikey SET enabled = 0 WHERE id = ?').run(created.id);
      await request(fixtureTarget.mount(app))
        .get('/api/connectors/program/reviews/review-a')
        .set('Authorization', `Bearer ${created.key}`)
        .expect(401);
      expect(reviews.getProgramStatus).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
