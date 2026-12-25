/**
 * A connection's notification doors on the capability mount (DOR-4978, DOR-5520): the same
 * answers on their REST paths and on `/invoke`, only for the owner, and the hand routes' own
 * sentences for a bad page link and an unknown failure.
 */
import { inspect } from 'node:util';
import { noopLogger } from '@dorkos/shared/logger';
import { createDb, runMigrations } from '@dorkos/db';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../env.js';
import { logger } from '../../lib/logger.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { connectionEventDomain } from '../../services/connectors/events/owner-event-capabilities.js';
import type { ConnectionOwnerDeps } from '../../services/connectors/resources/owner-capabilities.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import {
  createConnectorEventsRoutes,
  type ConnectorEventsRouterDeps,
} from '../connector-events.js';
import { managedCloudRefusalCode } from '../managed-cloud-error.js';
import { withOwnerDoors } from './connector-owner-doors.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
const ORIGIN = `http://localhost:${env.DORKOS_PORT}`;
const C = '/api/connectors/connections/connection-a/events';
const SOURCE = { setupMode: 'byo_webhook', configured: false, endpoint: null, reason: null };

const db = createDb(':memory:');
runMigrations(db);
afterAll(() => db.$client.close());
const events = {
  store: {
    db,
    get: vi.fn(),
    list: vi.fn(() => ({ subscriptions: [], nextCursor: null })),
    connection: vi.fn(() => ({ providerInstanceId: 'provider-a', mode: 'byo', toolkit: 'gmail' })),
  },
  subscriptions: { discover: vi.fn(), remove: vi.fn() },
  grants: { approve: vi.fn(), describe: vi.fn() },
  settings: { describe: vi.fn(() => SOURCE), configure: vi.fn() },
  managed: { reconcile: vi.fn(async () => false) },
};
const bar = {
  resolveOwner: () => OWNER,
  loginEnabled: () => true,
  trustedOrigins: () => [ORIGIN],
  isAccountOwner: () => true,
};
const deps = { ...events, ...bar } as unknown as ConnectorEventsRouterDeps;

const owner = frontDoorStepUpHarness(() => {
  const registry = composeRegistry([connectionEventDomain], {
    logger: noopLogger,
    connectionOwnerDeps: {
      cloudRefusalCode: managedCloudRefusalCode,
      events,
    } as unknown as ConnectionOwnerDeps,
  });
  return [
    ...withOwnerDoors(createConnectorEventsRoutes, deps),
    {
      path: '/api/capabilities',
      routes: createCapabilitiesInvokeRoutes(registry, { accountDecision: bar }),
    },
  ];
});

const invoke = (id: string) => owner.call('post', `/api/capabilities/${id}/invoke`);

beforeEach(() => vi.clearAllMocks());

describe('a connection’s notification doors', () => {
  it('answers where updates come in on the REST path and on /invoke', async () => {
    const rest = await owner.call('get', `${C}/source`);
    expect(rest.status).toBe(200);
    expect(rest.body).toMatchObject(SOURCE);
    const tool = await invoke('connectors.get_event_source').send({ connectionId: 'connection-a' });
    expect(tool.status).toBe(200);
    expect(JSON.stringify(tool.body)).toContain('byo_webhook');
  });

  it('refuses an agent before any service runs, on both doors', async () => {
    const rest = await owner.call('get', `${C}/subscriptions`).set('X-DorkOS-Agent', 'agent-a');
    expect(rest.status).toBe(403);
    const tool = await invoke('connectors.list_event_subscriptions')
      .set('X-DorkOS-Agent', 'agent-a')
      .send({ connectionId: 'connection-a' });
    expect(tool.status).toBe(403);
    expect(events.store.list).not.toHaveBeenCalled();
  });

  it('says the hand route’s sentence for a bad page link, with no issues', async () => {
    const res = await owner.call('get', `${C}/subscriptions?extra=1`);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'invalid_request',
      detail: 'Check the notification settings and try again.',
    });
    expect(res.body.issues).toBeUndefined();
  });

  it('answers an unknown failure as notifications being unavailable', async () => {
    events.subscriptions.discover.mockRejectedValueOnce(new Error('made-up outage'));
    const res = await owner.call('get', `${C}/definitions`);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      code: 'temporarily_unavailable',
      detail: 'Notifications aren’t available right now. Try again later.',
    });
  });

  it.each([
    ['connectors.list_event_definitions', 'get', '/definitions', events.subscriptions.discover],
    ['connectors.list_event_subscriptions', 'get', '/subscriptions', events.store.list],
    ['connectors.get_event_source', 'get', '/source', events.store.connection],
    ['connectors.remove_event_subscription', 'delete', '/subscriptions/s-1', events.store.get],
  ] as const)(
    'logs only the door and the error’s class when %s fails',
    async (id, verb, at, work) => {
      const names = ['error', 'fatal', 'warn', 'log', 'info', 'success', 'debug', 'trace'] as const;
      const levels = names.map((level) => vi.spyOn(logger, level));
      const cause = new Error('made-up-cause-words');
      const failure = Object.assign(new TypeError('made-up-message-words', { cause }), {
        code: 'made-up-service-code',
      });
      (work as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
        throw failure;
      });
      try {
        expect((await owner.call(verb, `${C}${at}`)).status).toBe(503);
        const logged = levels.map((spy) => spy.mock.calls);
        expect(logged[0]).toEqual([[expect.any(String), { id, error: 'TypeError' }]]);
        expect(inspect(logged, { depth: null })).not.toContain('made-up');
      } finally {
        for (const spy of levels) spy.mockRestore();
      }
    }
  );
});
