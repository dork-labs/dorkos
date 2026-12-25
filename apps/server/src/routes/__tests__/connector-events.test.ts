import { afterEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations, connectorProviderInstances, connections } from '@dorkos/db';
import type { ConnectorEventCapability } from '@dorkos/shared/connector-events';
import type { ConnectorProvider } from '@dorkos/shared/connector-provider';
import type { ConnectorEventDefinition } from '@dorkos/shared/connector-event-schemas';
import { createConnectorEventsRoutes } from '../connector-events.js';
import type { ConnectorEventMiniApps } from '../../services/connectors/events/event-receivers.js';
import { withOwnerDoors } from './connector-owner-doors.js';
import { getStaticLocalOrigins } from '../../lib/trusted-origins.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { ConnectorSubscriptionStore } from '../../services/connectors/events/subscription-store.js';
import { ConnectorSubscriptionService } from '../../services/connectors/events/subscription-service.js';
import { ConnectorEventGrantService } from '../../services/connectors/events/grant-service.js';
import { ManagedConnectorCloudError } from '../../services/core/auth/cloud-link-client.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install. The routes' own
// login lookup is injected per case.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

const owner = { kind: 'local_install', installationId: 'event-route-owner' } as const;
/** This server's own loopback origin: trusted by CORS, absent from the route's injected list. */
const CORS_ONLY_ORIGIN = getStaticLocalOrigins().find((origin) =>
  origin.startsWith('http://127.0.0.1')
)!;
const now = '2026-09-07T12:00:00.000Z';
const target = swappableServer();
const disposers: Array<() => void> = [];
afterEach(() => disposers.splice(0).forEach((dispose) => dispose()));
function fixture(
  options: { login?: boolean; denyDestination?: boolean; miniApps?: ConnectorEventMiniApps } = {}
) {
  const db = createDb(':memory:');
  runMigrations(db);
  disposers.push(() => db.$client.close());
  db.insert(connectorProviderInstances)
    .values({
      id: 'provider-a',
      type: 'test',
      mode: 'byo',
      displayName: 'Test',
      custody: 'self-host',
      capabilityJson: '{}',
      status: 'available',
      ownerKind: owner.kind,
      ownerId: owner.installationId,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(connections)
    .values({
      id: 'account-a',
      providerInstanceId: 'provider-a',
      externalAccountRef: 'private-account',
      toolkit: 'gmail',
      label: 'Work',
      status: 'active',
      enabled: true,
      lifecycleState: 'connected',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const definition: ConnectorEventDefinition = {
    eventType: 'GMAIL_NEW_MESSAGE',
    displayName: 'New message',
    toolkit: 'gmail',
    toolkitVersion: 'v1',
    definitionHash: `sha256:${'a'.repeat(64)}`,
    filterSchema: { type: 'object', properties: {}, additionalProperties: false },
    payloadSchema: {},
    deliveryMode: 'polling',
    expectedCadenceSeconds: null,
  };
  const discover = vi.fn(async () => ({ status: 'ok', definitions: [definition] }));
  const reconcile = vi.fn<ConnectorEventCapability['reconcileTrigger']>(async () => ({
    status: 'found',
    trigger: {
      providerTriggerRef: 'private-trigger',
      externalAccountRef: 'private-account',
      enabled: true,
    },
  }));
  const provider = {
    resolveToolkitVersion: async () => ({ status: 'ok', toolkitVersion: 'v1' }),
    events: { listDefinitions: discover, reconcileTrigger: reconcile },
  } as unknown as ConnectorProvider;
  const store = new ConnectorSubscriptionStore(db);
  const destinations = { authorize: () => !options.denyDestination };
  const subscriptions = new ConnectorSubscriptionService(
    store,
    { resolveProviderInstance: () => provider },
    destinations,
    () => now
  );
  const managed = { reconcile: vi.fn(async () => false), ready: () => false, stage: vi.fn() };
  const grants = new ConnectorEventGrantService(
    store,
    subscriptions,
    destinations,
    managed,
    () => now
  );
  const settings = {
    describe: vi.fn(() => ({
      setupMode: 'byo_webhook' as const,
      configured: false,
      endpoint: null,
      reason: null,
    })),
    configure: vi.fn(async () => ({
      setupMode: 'byo_webhook' as const,
      reason: null,
      configured: true,
      endpoint: 'https://instance.example/api/connectors/webhooks/provider-a',
    })),
  };
  // The hand routes and the notification doors the mount serves beside them (DOR-4978).
  target.mount(
    honoGroupListener(
      withOwnerDoors(createConnectorEventsRoutes, {
        store,
        subscriptions,
        grants,
        managed,
        settings,
        resolveOwner: () => owner,
        loginEnabled: () => options.login ?? false,
        trustedOrigins: () => ['http://localhost:4241'],
        ...(options.miniApps && { miniApps: options.miniApps }),
      })
    )
  );
  return {
    db,
    store,
    settings,
    managed,
    discover,
    reconcile,
    reconstruct: () => {
      const restored = new ConnectorSubscriptionStore(db);
      return new ConnectorEventGrantService(
        restored,
        new ConnectorSubscriptionService(
          restored,
          { resolveProviderInstance: () => provider },
          destinations,
          () => now
        ),
        destinations,
        managed,
        () => now
      );
    },
  };
}
const prefix = '/api/connectors/connections/account-a/events';
async function creation() {
  const page = await request(target.server).get(`${prefix}/definitions`);
  expect(page.status).toBe(200);
  return {
    definitionId: page.body.definitions[0].id,
    filter: {},
    agentId: 'agent-a',
    destination: { kind: 'agent', id: 'agent-a' },
    requestId: '6be1ef29-aa17-4050-8c29-dcb235c1c372',
  };
}

// The gate verifies a presented key in every posture (DOR-5313): these are live keys.
useProgramKeys([{ bearer: 'synthetic', keyId: 'key-synthetic', userId: 'user-program' }]);

describe('owner notification HTTP boundary', () => {
  it('finishes a pending owner-created subscription after provider recovery and service restart', async () => {
    const f = fixture();
    const body = await creation();
    f.reconcile.mockResolvedValueOnce({ status: 'unavailable' });
    const created = await request(target.server).post(`${prefix}/subscriptions`).send(body);
    expect(created.status).toBe(202);
    expect(created.body.state).toBe('pending');
    expect(
      (await request(target.server).get(`${prefix}/subscriptions`)).body.subscriptions[0].state
    ).toBe('pending');
    expect(f.reconcile).toHaveBeenCalledTimes(1);
    await f.reconstruct().recoverPending(new AbortController().signal, 1);
    expect(
      (await request(target.server).get(`${prefix}/subscriptions`)).body.subscriptions[0]
    ).toMatchObject({ id: created.body.id, state: 'active' });
    expect(
      f.db.$client.prepare('SELECT count(*) AS n FROM connector_event_consent_commands').get()
    ).toEqual({ n: 1 });
  });

  it('discovers, explicitly creates, lists and revokes exact receive consent without leaking private identifiers', async () => {
    const f = fixture();
    const body = await creation();
    const created = await request(target.server).post(`${prefix}/subscriptions`).send(body);
    expect(created.status).toBe(201);
    expect(created.body.state).toBe('active');
    expect(JSON.stringify(created.body)).not.toMatch(
      /private-trigger|private-account|providerDefinitionRef/
    );
    expect((await request(target.server).post(`${prefix}/subscriptions`).send(body)).body).toEqual(
      created.body
    );
    expect(f.reconcile).toHaveBeenCalledTimes(1);
    expect(
      (await request(target.server).get(`${prefix}/subscriptions`)).body.subscriptions
    ).toHaveLength(1);
    expect(
      (await request(target.server).delete(`${prefix}/subscriptions/${created.body.id}`)).status
    ).toBe(204);
    expect((await request(target.server).post(`${prefix}/subscriptions`).send(body)).status).toBe(
      412
    );
    expect(
      (await request(target.server).get(`${prefix}/subscriptions`)).body.subscriptions
    ).toEqual([]);
    expect(f.reconcile).toHaveBeenCalledTimes(1);
  });
  it('removes a notification for good even when telling the hosted side fails', async () => {
    const f = fixture();
    f.db.$client.prepare("UPDATE connector_provider_instances SET mode = 'managed'").run();
    const body = await creation();
    const created = await request(target.server).post(`${prefix}/subscriptions`).send(body);
    f.managed.reconcile.mockRejectedValue(new Error('hosted side offline'));
    expect(
      (await request(target.server).delete(`${prefix}/subscriptions/${created.body.id}`)).status
    ).toBe(204);
    expect(f.managed.reconcile).toHaveBeenLastCalledWith(
      created.body.id,
      expect.any(Number),
      expect.anything()
    );
    expect(
      (await request(target.server).get(`${prefix}/subscriptions`)).body.subscriptions
    ).toEqual([]);
  });
  it.each([
    { authorization: 'Bearer synthetic' },
    { 'x-dorkos-agent': 'agent-a' },
    // An origin the chain's CORS lets through (this server's own loopback
    // origin) that the route's injected trusted list does not name, so the
    // route's own origin bar is the one that answers.
    { origin: CORS_ONLY_ORIGIN },
  ])('refuses machine or foreign-origin consent before discovery: %j', async (headers) => {
    const f = fixture();
    expect((await request(target.server).get(`${prefix}/definitions`).set(headers)).status).toBe(
      403
    );
    expect(f.discover).not.toHaveBeenCalled();
  });
  it('refuses a page on a foreign origin at the chain, before discovery', async () => {
    const f = fixture();
    const res = await request(target.server)
      .get(`${prefix}/definitions`)
      .set('origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect(res.body.detail).toBe(
      'This instance does not answer to pages from this address. If that is how you reach DorkOS, list it in DORKOS_CORS_ORIGIN, or open DorkOS at its own address.'
    );
    expect(f.discover).not.toHaveBeenCalled();
  });
  it('answers a DorkOS account refusal behind the definitions honestly, not as an outage', async () => {
    const f = fixture();
    f.discover
      .mockRejectedValueOnce(new ManagedConnectorCloudError('permission_upgrade_required'))
      .mockRejectedValueOnce(new ManagedConnectorCloudError('unauthorized'))
      .mockRejectedValueOnce(new Error('provider outage'));
    const upgrade = await request(target.server).get(`${prefix}/definitions`);
    expect(upgrade.status).toBe(401);
    expect(upgrade.headers['content-type']).toContain('application/problem+json');
    expect(upgrade.body.code).toBe('cloud_link_required');
    const unlinked = await request(target.server).get(`${prefix}/definitions`);
    expect(unlinked.status).toBe(401);
    expect(unlinked.body.code).toBe('cloud_link_required');
    const outage = await request(target.server).get(`${prefix}/definitions`);
    expect(outage.status).toBe(503);
    expect(outage.body.code).toBe('temporarily_unavailable');
    expect(JSON.stringify(outage.body)).not.toContain('provider outage');
  });

  it('requires the operator cookie while login is enabled', async () => {
    const f = fixture({ login: true });
    expect((await request(target.server).get(`${prefix}/subscriptions`)).status).toBe(403);
    expect(
      f.db.$client.prepare('SELECT count(*) AS n FROM connector_event_consent_commands').get()
    ).toEqual({ n: 0 });
  });
  it('rejects agent-selected private identity and unavailable destinations before upstream mutation', async () => {
    const f = fixture({ denyDestination: true });
    const body = await creation();
    expect(
      (
        await request(target.server)
          .post(`${prefix}/subscriptions`)
          .send({ ...body, hostedDefinitionId: 'private' })
      ).status
    ).toBe(400);
    expect((await request(target.server).post(`${prefix}/subscriptions`).send(body)).status).toBe(
      412
    );
    expect(f.reconcile).not.toHaveBeenCalled();
  });
  it('does not let a subscription ID escape its connection path or let a request ID change consent', async () => {
    const f = fixture();
    const body = await creation();
    const created = await request(target.server).post(`${prefix}/subscriptions`).send(body);
    expect(
      (
        await request(target.server).delete(
          `/api/connectors/connections/another/events/subscriptions/${created.body.id}`
        )
      ).status
    ).toBe(404);
    expect(
      (
        await request(target.server)
          .post(`${prefix}/subscriptions`)
          .send({ ...body, destination: { kind: 'room', id: 'other-room' } })
      ).status
    ).toBe(412);
    expect(f.store.active(created.body.id)).toBeDefined();
  });
  it('keeps signing input write-only and does not return service exceptions', async () => {
    const f = fixture();
    const body = {
      publicOrigin: 'https://instance.example',
      webhookSecret: 'synthetic-signing-sentinel',
    };
    const saved = await request(target.server).put(`${prefix}/source`).send(body);
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({
      setupMode: 'byo_webhook' as const,
      reason: null,
      configured: true,
      endpoint: 'https://instance.example/api/connectors/webhooks/provider-a',
    });
    expect(f.settings.configure).toHaveBeenCalledWith(owner, 'provider-a', body);
    f.settings.configure.mockRejectedValue(new Error(body.webhookSecret));
    const failure = await request(target.server).put(`${prefix}/source`).send(body);
    expect(failure.status).toBe(503);
    expect(JSON.stringify(failure.body)).not.toContain(body.webhookSecret);
  });
});

describe('the owner subscribes a mini app (one-wake §10.3)', () => {
  const declared = (extensionId: string, service: string, eventType: string) =>
    extensionId === 'pr-lookout' && service === 'gmail' && eventType === 'GMAIL_NEW_MESSAGE';
  const miniApps = {
    mayReceive: vi.fn(declared),
    dorkBotId: () => 'agent-dorkbot',
    nameOf: () => 'PR Lookout',
    receiversFor: (service: string) =>
      service === 'gmail'
        ? [{ id: 'pr-lookout', name: 'PR Lookout', eventTypes: ['GMAIL_NEW_MESSAGE'] }]
        : [],
    holdsReadGrant: vi.fn(() => true),
  };

  it('offers Settings the mini apps that may receive this service, only while the check is wired', async () => {
    fixture({ miniApps });
    const source = await request(target.server).get(`${prefix}/source`);
    expect(source.body.miniApps).toEqual([
      { id: 'pr-lookout', name: 'PR Lookout', eventTypes: ['GMAIL_NEW_MESSAGE'] },
    ]);
    fixture({ miniApps: { ...miniApps, dorkBotId: () => undefined } });
    expect((await request(target.server).get(`${prefix}/source`)).body).not.toHaveProperty(
      'miniApps'
    );
  });

  it('makes the subscription for DorkBot and routes it to a mini app that declared the event', async () => {
    const f = fixture({ miniApps });
    const body = { ...(await creation()), extensionId: 'pr-lookout' };
    const created = await request(target.server).post(`${prefix}/subscriptions`).send(body);
    expect(created.status).toBe(201);
    expect(miniApps.mayReceive).toHaveBeenCalledWith('pr-lookout', 'gmail', 'GMAIL_NEW_MESSAGE');
    const row = f.db.$client
      .prepare(
        `SELECT s.agent_id, s.destination_kind, s.destination_id, r.extension_id
         FROM connector_event_subscriptions s JOIN connector_event_app_routes r ON r.subscription_id = s.id`
      )
      .get();
    expect(row).toEqual({
      agent_id: 'agent-dorkbot',
      destination_kind: 'agent',
      destination_id: 'agent-dorkbot',
      extension_id: 'pr-lookout',
    });
    // Settings lists it under the mini app, never as DorkBot's.
    const miniApp = { id: 'pr-lookout', name: 'PR Lookout' };
    expect(created.body.miniApp).toEqual(miniApp);
    const listed = await request(target.server).get(`${prefix}/subscriptions`);
    expect(listed.body.subscriptions.map((s: { miniApp?: unknown }) => s.miniApp)).toEqual([
      miniApp,
    ]);
  });

  it('refuses a mini app that did not declare the event, and any mini app without the check wired', async () => {
    fixture({ miniApps });
    const body = { ...(await creation()), extensionId: 'other-app' };
    expect((await request(target.server).post(`${prefix}/subscriptions`).send(body)).status).toBe(
      409
    );
    // With no DorkBot here (spec `send-to-an-agent` §13.1) it says plainly why.
    fixture({ miniApps: { ...miniApps, dorkBotId: () => undefined } });
    const noDorkBot = await request(target.server)
      .post(`${prefix}/subscriptions`)
      .send({ ...(await creation()), extensionId: 'pr-lookout' });
    expect(noDorkBot.status).toBe(409);
    expect(noDorkBot.body.detail).toContain('need DorkBot');
    const f = fixture();
    const unwired = { ...(await creation()), extensionId: 'pr-lookout' };
    expect(
      (await request(target.server).post(`${prefix}/subscriptions`).send(unwired)).status
    ).toBe(409);
    expect(
      f.db.$client.prepare('SELECT count(*) AS n FROM connector_event_subscriptions').get()
    ).toEqual({ n: 0 });
  });

  it('lists the mini apps Settings offers by name, then id', async () => {
    const app = (id: string, name: string) => ({ id, name, eventTypes: ['GMAIL_NEW_MESSAGE'] });
    const offered = [app('b-app', 'Lookout'), app('c-app', 'Alpha'), app('a-app', 'Lookout')];
    fixture({ miniApps: { ...miniApps, receiversFor: () => offered } });
    const source = await request(target.server).get(`${prefix}/source`);
    expect(source.body.miniApps.map((m: { id: string }) => m.id)).toEqual([
      'c-app',
      'a-app',
      'b-app',
    ]);
  });

  it('neither offers nor subscribes a mini app without a live read grant on this account', async () => {
    const holdsReadGrant = vi.fn(() => false);
    const f = fixture({ miniApps: { ...miniApps, holdsReadGrant } });
    expect((await request(target.server).get(`${prefix}/source`)).body).not.toHaveProperty(
      'miniApps'
    );
    const body = { ...(await creation()), extensionId: 'pr-lookout' };
    const refused = await request(target.server).post(`${prefix}/subscriptions`).send(body);
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toBe(
      'That mini app can’t read this app yet. Give it access first.'
    );
    expect(holdsReadGrant).toHaveBeenCalledWith('pr-lookout', 'account-a');
    expect(
      f.db.$client.prepare('SELECT count(*) AS n FROM connector_event_subscriptions').get()
    ).toEqual({ n: 0 });
  });

  it('cleans and caps a long mini app name everywhere the owner reads it', async () => {
    const raw = `\u0007Look${'o'.repeat(2_000)}ut\n<b>`;
    fixture({
      miniApps: {
        ...miniApps,
        nameOf: () => raw,
        receiversFor: () => [{ id: 'pr-lookout', name: raw, eventTypes: ['GMAIL_NEW_MESSAGE'] }],
      },
    });
    const body = { ...(await creation()), extensionId: 'pr-lookout' };
    const created = await request(target.server).post(`${prefix}/subscriptions`).send(body);
    const listed = await request(target.server).get(`${prefix}/subscriptions`);
    const source = await request(target.server).get(`${prefix}/source`);
    expect([created.status, listed.status, source.status]).toEqual([201, 200, 200]);
    for (const name of [
      created.body.miniApp.name,
      listed.body.subscriptions[0].miniApp.name,
      source.body.miniApps[0].name,
    ]) {
      expect(name).toMatch(/^Lookooo+$/);
      expect(name.length).toBeLessThanOrEqual(80);
    }
  });
});
