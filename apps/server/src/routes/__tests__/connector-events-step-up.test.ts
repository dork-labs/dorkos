/**
 * Sending an app's updates to an agent and saving a signing secret wait for the
 * owner to confirm it's them (DOR-4355). Removing a notification stays immediate.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '@dorkos/db';
import { env } from '../../env.js';
import {
  createConnectorEventsRoutes,
  type ConnectorEventsRouterDeps,
} from '../connector-events.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { withOwnerDoors } from './connector-owner-doors.js';
import { inspect } from 'node:util';
import { noopLogger } from '@dorkos/shared/logger';
import { logger } from '../../lib/logger.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { connectionEventDomain } from '../../services/connectors/events/owner-event-capabilities.js';
import type { ConnectionOwnerDeps } from '../../services/connectors/resources/owner-capabilities.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { managedCloudRefusalCode } from '../managed-cloud-error.js';
import { peekHeldStepUp } from '../../services/core/auth/step-up/step-up-holds.js';

const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
const ORIGIN = `http://localhost:${env.DORKOS_PORT}`;
const PREFIX = '/api/connectors/connections/connection-a/events';
const SIGNING_SECRET = 'whsec_made_up_northwind_secret';
const SUBSCRIPTION = {
  id: 'subscription-a',
  connectionId: 'connection-a',
  definitionId: 'definition-a',
  eventType: 'GMAIL_NEW_MESSAGE',
  displayName: 'New message',
  deliveryMode: 'polling',
  expectedCadenceSeconds: null,
  agentId: 'agent-a',
  destination: { kind: 'agent', id: 'agent-a' },
  filter: {},
  scopeVersion: 1,
  state: 'active',
  lastDelivery: null,
  chatSessionId: null,
};
const CREATE = {
  requestId: '6be1ef29-aa17-4050-8c29-dcb235c1c372',
  definitionId: 'definition-a',
  filter: {},
  agentId: 'agent-a',
  destination: { kind: 'agent', id: 'agent-a' },
};

describe('notification confirmation', () => {
  // A real, empty store: no subscription here is routed to a mini app.
  const db = createDb(':memory:');
  runMigrations(db);
  afterAll(() => db.$client.close());
  const store = {
    db,
    get: vi.fn(() => SUBSCRIPTION),
    list: vi.fn(),
    connection: vi.fn(() => ({ providerInstanceId: 'provider-a', mode: 'byo', toolkit: 'github' })),
  };
  const grants = {
    describe: vi.fn(() => [{ eventType: 'GITHUB_PULL_REQUEST_EVENT' }]),
    approve: vi.fn(async () => ({
      state: 'ready',
      selections: [{ subscriptionId: 'subscription-a' }],
    })),
  };
  const settings = {
    describe: vi.fn(),
    configure: vi.fn(async () => ({
      setupMode: 'byo_webhook',
      configured: true,
      endpoint: 'https://northwind.example.test/api/connectors/webhooks/provider-a',
      reason: null,
    })),
  };
  const subscriptions = { discover: vi.fn(), remove: vi.fn(async () => undefined) };
  // The hand routes, with the notification doors the mount serves beside them (DOR-4978).
  const dorkBotId = vi.fn(() => 'agent-dorkbot');
  const deps = {
    store,
    subscriptions,
    grants,
    settings,
    managed: { reconcile: vi.fn(async () => false) },
    miniApps: {
      mayReceive: () => true,
      dorkBotId,
      nameOf: (id: string) => ({ 'pr-lookout': 'PR Lookout' })[id],
      receiversFor: () => [],
      holdsReadGrant: () => true,
    },
    resolveOwner: () => OWNER,
    loginEnabled: () => true,
    trustedOrigins: () => [ORIGIN],
  } as unknown as ConnectorEventsRouterDeps;
  const owner = frontDoorStepUpHarness(() => [
    ...withOwnerDoors(createConnectorEventsRoutes, deps),
    {
      path: '/api/capabilities',
      routes: createCapabilitiesInvokeRoutes(
        composeRegistry([connectionEventDomain], {
          logger: noopLogger,
          connectionOwnerDeps: {
            cloudRefusalCode: managedCloudRefusalCode,
            events: deps,
          } as unknown as ConnectionOwnerDeps,
        }),
        { accountDecision: deps }
      ),
    },
  ]);
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('holds sending updates to an agent until the owner confirms', async () => {
    const held = await owner.call('post', `${PREFIX}/subscriptions`, 'own-tunnel').send(CREATE);
    expect(held.status).toBe(428);
    expect(grants.approve).not.toHaveBeenCalled();
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel', true)).body.code).toBe(
      'held_by_another_browser'
    );
    expect(grants.approve).not.toHaveBeenCalled();
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
      status: 201,
      result: { id: 'subscription-a', state: 'active' },
    });
    expect(grants.approve).toHaveBeenCalledOnce();
  });

  it('binds a held mini app subscribe to that mini app, and names it on the card', async () => {
    const hold = async (extensionId: string) => {
      const res = await owner
        .call('post', `${PREFIX}/subscriptions`, 'own-tunnel')
        .send({ ...CREATE, extensionId });
      expect(res.status).toBe(428);
      return { id: res.body.heldActionId as string, held: peekHeldStepUp(res.body.heldActionId)! };
    };
    const other = await hold('issue-lookout');
    const named = await hold('pr-lookout');
    // The mini app is in the input the commit compares, so the two holds differ.
    expect(named.held.canonicalHash).not.toBe(other.held.canonicalHash);
    expect(named.held.reason).toBe('Send updates from this app to the mini app PR Lookout.');
    expect(named.held.reason).not.toContain('one of your agents');
    expect((await owner.confirm(named.id, 'own-tunnel')).body).toMatchObject({
      ok: true,
      status: 201,
      result: { id: 'subscription-a', state: 'active' },
    });
    expect(grants.approve).toHaveBeenCalledExactlyOnceWith(
      OWNER,
      expect.objectContaining({ extensionId: 'pr-lookout' }),
      expect.anything()
    );
  });

  it('holds the same choice sent by its id, and refuses it from the network', async () => {
    const byId = '/api/capabilities/connectors.add_event_subscription/invoke';
    const choice = { connectionId: 'connection-a', updates: CREATE };
    const away = await owner.call('post', byId, 'lan').send(choice);
    expect([away.status, away.body.heldActionId]).toEqual([403, undefined]);
    const held = await owner.call('post', byId, 'own-tunnel').send(choice);
    expect(held.status).toBe(428);
    expect(grants.approve).not.toHaveBeenCalled();
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
      result: { id: 'subscription-a' },
    });
    expect(grants.approve).toHaveBeenCalledOnce();
  });

  it('refuses a body that is not exactly a choice of updates, in one sentence', async () => {
    // The path names the account: a body that names one too is refused, never quietly ignored.
    for (const body of [{ ...CREATE, connectionId: 'connection-b' }, { ...CREATE, extra: 1 }, []]) {
      const res = await owner.call('post', `${PREFIX}/subscriptions`, 'own-tunnel').send(body);
      expect(res.status).toBe(400);
      expect(res.body.detail).toBe('Check the notification settings and try again.');
      expect(res.body.issues).toBeUndefined();
    }
    expect(grants.approve).not.toHaveBeenCalled();
  });

  it('sends nothing when the mini app’s updates would go to another agent by the confirm', async () => {
    const held = await owner
      .call('post', `${PREFIX}/subscriptions`, 'own-tunnel')
      .send({ ...CREATE, extensionId: 'pr-lookout' });
    dorkBotId.mockReturnValueOnce('agent-another');
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      status: 412,
      result: { code: 'updates_changed' },
    });
    expect(grants.approve).not.toHaveBeenCalled();
  });

  it('keeps an unexpected error’s own words out of the answer and the log', async () => {
    const marker = 'made-up-private-marker';
    const levels = ['debug', 'info', 'warn', 'error'] as const;
    const spies = levels.map((level) => vi.spyOn(logger, level));
    grants.approve.mockRejectedValueOnce(new TypeError(marker));
    const held = await owner.call('post', `${PREFIX}/subscriptions`, 'own-tunnel').send(CREATE);
    const done = await owner.confirm(held.body.heldActionId, 'own-tunnel');
    expect(done.body).toMatchObject({ status: 503, result: { code: 'temporarily_unavailable' } });
    expect(done.text).not.toContain(marker);
    const logged = inspect(
      spies.flatMap((spy) => spy.mock.calls),
      { depth: 8 }
    );
    expect(logged).not.toContain(marker);
    expect(logged).toContain('TypeError');
    spies.forEach((spy) => spy.mockRestore());
  });

  it('answers a held one that no longer fits in its own words', async () => {
    grants.approve.mockResolvedValueOnce({ state: 'unavailable', selections: [] });
    const held = await owner.call('post', `${PREFIX}/subscriptions`, 'own-tunnel').send(CREATE);
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
      status: 412,
      result: { code: 'updates_changed' },
    });
  });

  it('holds a signing secret, and never puts it in what it holds', async () => {
    const held = await owner
      .call('put', `${PREFIX}/source`, 'own-tunnel')
      .send({ publicOrigin: 'https://northwind.example.test', webhookSecret: SIGNING_SECRET });
    expect(held.status).toBe(428);
    expect(JSON.stringify(held.body)).not.toContain(SIGNING_SECRET);
    expect(settings.configure).not.toHaveBeenCalled();
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel', true)).body.code).toBe(
      'held_by_another_browser'
    );
    expect(settings.configure).not.toHaveBeenCalled();
    const confirmed = await owner.confirm(held.body.heldActionId, 'own-tunnel');
    expect(confirmed.body).toMatchObject({ ok: true, status: 200, result: { configured: true } });
    expect(JSON.stringify(confirmed.body)).not.toContain(SIGNING_SECRET);
    expect(settings.configure).toHaveBeenCalledExactlyOnceWith(OWNER, 'provider-a', {
      publicOrigin: 'https://northwind.example.test',
      webhookSecret: SIGNING_SECRET,
    });
  });

  it('keeps both refused from the network', async () => {
    const created = await owner.call('post', `${PREFIX}/subscriptions`, 'lan').send(CREATE);
    const saved = await owner
      .call('put', `${PREFIX}/source`, 'lan')
      .send({ publicOrigin: 'https://northwind.example.test', webhookSecret: SIGNING_SECRET });
    for (const res of [created, saved]) {
      expect(res.status).toBe(403);
      expect(res.body.heldActionId).toBeUndefined();
    }
    expect(grants.approve).not.toHaveBeenCalled();
    expect(settings.configure).not.toHaveBeenCalled();
  });

  it('removes a notification at once', async () => {
    const res = await owner.call('delete', `${PREFIX}/subscriptions/subscription-a`, 'own-tunnel');
    expect(res.status).toBe(204);
    expect(subscriptions.remove).toHaveBeenCalledOnce();
  });
});
