/**
 * A program's own reads of the connected apps, and the app catalog, on the capability mount: the
 * same answers on their REST paths and on `/invoke`, the hand routes' own refusals, and nothing of
 * an unexpected failure's words in an answer or the log.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import { INVALID_CURSOR_DETAIL } from '@dorkos/shared/paging';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { logger } from '../../lib/logger.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { ManagedConnectorCloudError } from '../../services/core/auth/cloud-link-client.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { ConnectorEventAccessError } from '../../services/connectors/events/access-query-service.js';
import { ConnectorAccessQueryError } from '../../services/connectors/execution/access-query-service.js';
import { ConnectorManagementReviewError } from '../../services/connectors/management-review-service.js';
import { programKeyOperationKeys } from '../../services/connectors/principal/program-key-routes.js';
import { createServerPrincipal } from '../../services/connectors/principal/server-principal.js';
import { connectionProgramDomain } from '../../services/connectors/program-doors/program-door-capabilities.js';
import { connectionCatalogDomain } from '../../services/connectors/catalog/catalog-capability.js';
import type { ConnectionOwnerDeps } from '../../services/connectors/resources/owner-capabilities.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import {
  createConnectorExecutionRoutes,
  type ConnectorExecutionRouterDeps,
} from '../connector-execution.js';
import { connectorStoreUnavailable } from '../connector-owner-boundary.js';
import { managedCloudRefusalCode } from '../managed-cloud-error.js';
import { withOwnerDoors } from './connector-owner-doors.js';

const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
useProgramKeys([{ bearer: 'program-key', keyId: 'key-1', userId: 'user-owner' }]);

// The `/api` chain reads the login setting from a real config store: off.
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-connector-program-doors-'));
beforeAll(() => initConfigManager(configDir));
afterAll(() => fs.rmSync(configDir, { recursive: true, force: true }));

const usage = { listConnections: vi.fn(), listOperations: vi.fn(), listAgentUsage: vi.fn() };
const eventAccess = { listSubscriptions: vi.fn() };
const reviews = { getProgramStatus: vi.fn() };
const query = { catalog: vi.fn() };
const bar = {
  resolveOwner: () => OWNER,
  loginEnabled: () => false,
  trustedOrigins: () => ['http://localhost:4242'],
  programPrincipals: {
    mint: () => createServerPrincipal({ kind: 'program', owner: OWNER, credentialId: 'key-1' }),
  },
};
const services = { usage, eventAccess, reviews, query } as unknown as Partial<ConnectionOwnerDeps>;
const registry = composeRegistry([connectionProgramDomain, connectionCatalogDomain], {
  logger: noopLogger,
  connectionOwnerDeps: {
    ...services,
    cloudRefusalCode: managedCloudRefusalCode,
  } as unknown as ConnectionOwnerDeps,
});
let storeStatus: 'ready' | 'migration_failed' = 'ready';
const store = {
  migrationHealth: () => ({ status: storeStatus, migrated: false }) as never,
};
const SCOUT = { agentPath: '/agents/scout', displayName: 'Scout', createdAt: '' };
const groups = [
  ...withOwnerDoors(
    createConnectorExecutionRoutes,
    {
      ...bar,
      connectorRegistry: store,
    } as unknown as ConnectorExecutionRouterDeps,
    services
  ),
  {
    path: '/api/capabilities',
    routes: createCapabilitiesInvokeRoutes(registry, {
      connectorProgram: bar,
      prechecks: { 'connector-store': () => connectorStoreUnavailable(store) },
    }),
  },
];
// The header `scout` is an agent the chain verified; any other value is one it could not.
const app = honoGroupListener(groups, {
  before: async (c, next) => {
    if (c.req.header('x-dorkos-agent') === 'scout') c.set('agentIdentity', SCOUT);
    await next();
  },
});
const target = swappableServer();

const KEY = 'Bearer program-key';
const rest = (url: string) =>
  request(target.mount(app)).get(`/api/connectors${url}`).set('Authorization', KEY);
const invoke = (id: string, input: object) =>
  request(target.mount(app))
    .post(`/api/capabilities/${id}/invoke`)
    .set('Authorization', KEY)
    .send(input);

beforeEach(() => {
  vi.resetAllMocks();
  storeStatus = 'ready';
  usage.listConnections.mockResolvedValue({ connections: [{ connectionId: 'c1' }] });
  usage.listOperations.mockResolvedValue({
    connectionId: 'c1',
    operations: [{ operationRevisionId: 'r1' }],
  });
  usage.listAgentUsage.mockResolvedValue({ items: [] });
  eventAccess.listSubscriptions.mockResolvedValue({ agentId: 'agent-a', subscriptions: [] });
  reviews.getProgramStatus.mockReturnValue({ reviewRequestId: 'r1', state: 'pending' });
  query.catalog.mockResolvedValue({ services: [], warnings: [] });
});

/** Each read: its path, its id and input, the service it calls, and what that is called with. */
const READS = [
  [
    'connectors.list_accessible_connections',
    '/accessible?agentId=agent-a',
    { agentId: 'agent-a' },
    usage.listConnections,
    [OWNER, 'agent-a'],
    { connections: [{ connectionId: 'c1' }], nextCursor: null },
  ],
  [
    'connectors.list_accessible_operations',
    '/accessible/c1/operations?agentId=agent-a',
    { agentId: 'agent-a', connectionId: 'c1' },
    usage.listOperations,
    [OWNER, 'agent-a', 'c1'],
    { connectionId: 'c1', operations: [{ operationRevisionId: 'r1' }], nextCursor: null },
  ],
  [
    'connectors.list_accessible_subscriptions',
    '/accessible/subscriptions?agentId=agent-a&limit=5',
    { agentId: 'agent-a', limit: 5 },
    eventAccess.listSubscriptions,
    [
      expect.objectContaining({ claims: expect.objectContaining({ credentialId: 'key-1' }) }),
      { agentId: 'agent-a', limit: 5 },
    ],
    { agentId: 'agent-a', subscriptions: [] },
  ],
  [
    'connectors.list_agent_usage',
    '/usage/agent?agentId=agent-a&limit=5',
    { agentId: 'agent-a', limit: 5 },
    usage.listAgentUsage,
    [OWNER, 'agent-a', { agentId: 'agent-a', limit: 5 }],
    { items: [] },
  ],
  [
    'connectors.get_program_review',
    '/program/reviews/r1',
    { reviewRequestId: 'r1' },
    reviews.getProgramStatus,
    [{ kind: 'program', requesterId: 'key-1', owner: OWNER }, 'r1'],
    { reviewRequestId: 'r1', state: 'pending' },
  ],
] as const;

describe('a program’s own reads', () => {
  it.each(READS)(
    '%s answers the same on its path and by id',
    async (id, url, input, service, calledWith, body) => {
      await rest(url).expect(200, body);
      expect(service).toHaveBeenLastCalledWith(...calledWith);
      await invoke(id, input).expect(200, body);
      expect(service).toHaveBeenCalledTimes(2);
      expect(service).toHaveBeenLastCalledWith(...calledWith);
    }
  );

  it.each(READS)(
    '%s refuses anyone without a key, on both doors',
    async (id, url, input, service) => {
      const byPath = await request(target.mount(app)).get(`/api/connectors${url}`).expect(401);
      const byId = await request(target.mount(app))
        .post(`/api/capabilities/${id}/invoke`)
        .send(input)
        .expect(401);
      expect(byId.body).toEqual(byPath.body);
      expect(byPath.body.code).toBe('unauthenticated');
      expect(service).not.toHaveBeenCalled();
    }
  );

  it.each(READS)(
    '%s says the store did not start before it asks for a key, on both doors',
    async (id, url, input) => {
      storeStatus = 'migration_failed';
      const byPath = await request(target.mount(app)).get(`/api/connectors${url}`).expect(503);
      const byId = await request(target.mount(app))
        .post(`/api/capabilities/${id}/invoke`)
        .send(input)
        .expect(503);
      expect(byPath.body.detail).toBe(
        'Connected apps didn’t start. Restart DorkOS, then try again.'
      );
      expect(byId.body).toEqual(byPath.body);
    }
  );

  it.each(READS)(
    '%s answers a failure nobody expected as the server’s own, logging none of its words',
    async (id, url, input, service) => {
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      vi.mocked(service).mockImplementation(() => {
        throw new TypeError('marker-private-words');
      });
      for (const res of [await rest(url), await invoke(id, input)]) {
        expect(res.status).toBe(500);
        expect(res.body).toMatchObject({
          code: 'internal_error',
          detail: 'DorkOS hit an error. It’s in the server log.',
        });
        expect(JSON.stringify(res.body)).not.toContain('marker-private-words');
      }
      expect(error).toHaveBeenCalledWith('[Capabilities] A capability failed unexpectedly', {
        capabilityId: id,
        error: 'TypeError',
        code: 'UNEXPECTED_FAILURE',
      });
      expect(JSON.stringify(error.mock.calls)).not.toContain('marker-private-words');
      error.mockRestore();
    }
  );

  // Each with the code and sentence the hand route sent for it.
  it.each([
    [
      READS[2],
      new ConnectorEventAccessError('credential_unavailable'),
      401,
      'unauthenticated',
      'That API key isn’t valid anymore. Use another key.',
    ],
    [
      READS[2],
      new ConnectorEventAccessError('agent_not_owned'),
      404,
      'not_found',
      'That agent isn’t here.',
    ],
    [
      READS[2],
      new ConnectorEventAccessError('invalid_cursor'),
      400,
      'invalid_request',
      'That page link has expired. Start the list again.',
    ],
    [
      READS[1],
      new ConnectorAccessQueryError('connection_not_found', 'private words'),
      404,
      'not_found',
      'That app isn’t connected anymore. Pick it again from the list.',
    ],
    [
      READS[4],
      new ConnectorManagementReviewError('review_not_found', 'private words'),
      404,
      'not_found',
      'That review isn’t here anymore.',
    ],
    [
      READS[3],
      new ManagedConnectorCloudError('unavailable'),
      503,
      'cloud_unavailable',
      'DorkOS’s servers aren’t answering. Nothing changed. Try again soon.',
    ],
  ] as const)('%s says a service’s refusal in its own words', async (read, thrown, ...answer) => {
    const [status, code, detail] = answer;
    const [id, url, input, service] = read;
    vi.mocked(service).mockImplementation(() => {
      throw thrown;
    });
    for (const res of [await rest(url), await invoke(id, input)]) {
      expect(res.status).toBe(status);
      expect(res.body).toMatchObject({ code, detail });
    }
  });

  it('refuses a cursor from another list before reading it', async () => {
    usage.listConnections.mockResolvedValue({
      connections: [{ connectionId: 'c1' }, { connectionId: 'c2' }],
    });
    const { body } = await rest('/accessible?agentId=agent-a&limit=1').expect(200);
    usage.listConnections.mockClear();
    const refused = await rest(`/accessible?agentId=agent-b&cursor=${body.nextCursor}`).expect(400);
    expect(refused.body).toMatchObject({ code: 'invalid_request', detail: INVALID_CURSOR_DETAIL });
    await invoke('connectors.list_accessible_operations', {
      agentId: 'agent-a',
      connectionId: 'c1',
      cursor: body.nextCursor,
    }).expect(400);
    expect(usage.listConnections).not.toHaveBeenCalled();
    expect(usage.listOperations).not.toHaveBeenCalled();
  });

  it('reads the account its path names, whatever the query names', async () => {
    await rest('/accessible/c1/operations?agentId=agent-a&connectionId=c2').expect(200);
    expect(usage.listOperations.mock.calls).toEqual([[OWNER, 'agent-a', 'c1']]);
  });

  it('are the reads the API document marks as API-key only', () => {
    const served = connectionProgramDomain.capabilities.map(
      ({ surfaces }) => `${surfaces.http!.method.toUpperCase()} ${surfaces.http!.path}`
    );
    const listed = [...programKeyOperationKeys()].filter((key) => key.startsWith('GET '));
    expect(served.sort()).toEqual(listed.sort());
  });
});

describe('the app catalog', () => {
  const SETUP = 'x-dorkos-catalog-auth-setup';

  it('answers the same by id, and sets its headers on its own path alone', async () => {
    const byPath = await rest('/catalog?q=mail&limit=20').set(SETUP, '1').expect(200);
    const byId = await invoke('connectors.list_catalog', { q: 'mail', limit: 20 })
      .set(SETUP, '1')
      .expect(200);
    expect(byId.body).toEqual(byPath.body);
    expect(byPath.headers.vary).toBe(`Origin, ${SETUP}`);
    expect(byPath.headers['cache-control']).toBe('private, no-store');
    expect(byId.headers.vary ?? '').not.toContain(SETUP);
    const asked = expect.objectContaining({
      includeAuthenticationSetup: true,
      query: 'mail',
      limit: 20,
      signal: expect.any(AbortSignal),
    });
    expect(query.catalog.mock.calls).toEqual([[asked], [asked]]);
  });

  it.each(['scout', 'revoked'])('answers an agent as anyone: %s', async (agent) => {
    const { body } = await rest('/catalog').expect(200);
    const byPath = await request(target.mount(app))
      .get('/api/connectors/catalog')
      .set('X-DorkOS-Agent', agent);
    const byId = await request(target.mount(app))
      .post('/api/capabilities/connectors.list_catalog/invoke')
      .set('X-DorkOS-Agent', agent)
      .send({});
    expect([byPath.status, byPath.body]).toEqual([200, body]);
    expect([byId.status, byId.body]).toEqual([200, body]);
  });

  it('says the store did not start, on both doors', async () => {
    storeStatus = 'migration_failed';
    await rest('/catalog').expect(503);
    await invoke('connectors.list_catalog', {}).expect(503);
    expect(query.catalog).not.toHaveBeenCalled();
  });

  it('sets them on a failed read too, and on no refused query', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    query.catalog.mockRejectedValueOnce(new Error('made-up outage'));
    const failed = await rest('/catalog').expect(500);
    expect(failed.body).toMatchObject({
      code: 'internal_error',
      detail: 'DorkOS couldn’t finish that for this app. Try again.',
    });
    expect(failed.headers['cache-control']).toBe('private, no-store');
    expect(failed.headers.vary).toBe(`Origin, ${SETUP}`);
    const refused = await rest('/catalog?extra=1').expect(400);
    expect(refused.headers['cache-control']).not.toBe('private, no-store');
    expect(refused.headers.vary).not.toContain(SETUP);
    error.mockRestore();
  });

  it('is refused with no request to say what its caller asked for', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    await expect(registry.invoke('connectors.list_catalog', {}, {})).rejects.toMatchObject({
      payload: { code: 'CONNECTION_REQUEST_FAILED' },
    });
    expect(query.catalog).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('stops when the client goes away', async () => {
    let begin!: () => void;
    const begun = new Promise<void>((resolve) => (begin = resolve));
    const ended = new Promise<void>((resolve) => {
      query.catalog.mockImplementation(({ signal }: { signal: AbortSignal }) => {
        begin();
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            resolve();
            reject(new Error('stopped'));
          });
        });
      });
    });
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const { port } = target.mount(app).address() as AddressInfo;
    const req = http.request({ host: '127.0.0.1', port, path: '/api/connectors/catalog' });
    req.on('error', () => undefined);
    req.end();
    await begun;
    req.destroy();
    await ended;
    expect(query.catalog).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});
