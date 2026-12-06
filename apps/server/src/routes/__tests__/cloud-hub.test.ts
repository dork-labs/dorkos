/**
 * A hub is never linked to an account (DOR-2935): its key comes from its
 * environment and is its own, so the link, relink and unlink writes refuse
 * there, before reaching the link manager. The reads and the link check stay
 * open. On a person's own computer the writes still reach it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';

const role = vi.hoisted(() => ({ value: 'hub' as 'computer' | 'hub' }));
vi.mock('../../lib/server-role.js', () => ({ currentServerRole: () => role.value }));
// The front door is not what this file is about: it admits everything here.
vi.mock('../../services/core/hub/hub-serving.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/hub/hub-serving.js')>()),
  admitHubRequest: () => null,
  trackHubConnection: () => {},
}));
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));
const manager = vi.hoisted(() => ({
  startLink: vi.fn(async () => ({})),
  getStatus: vi.fn(() => ({ state: 'idle' })),
  suggestedDeviceName: vi.fn(() => 'Mac 4F2'),
  unlink: vi.fn(async () => undefined),
  cancelLink: vi.fn(async () => ({ state: 'idle' })),
  getSummary: vi.fn(() => ({ linked: false, accountLabel: null, lastHeartbeatAt: null })),
  checkLink: vi.fn(async () => ({ linked: false, accountLabel: null, lastHeartbeatAt: null })),
}));
vi.mock('../../services/core/auth/cloud-link.js', () => ({
  getCloudLinkManager: () => manager,
  getCloudLinkGeneration: () => 0,
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: () => undefined, onChange: () => () => {} },
}));
vi.mock('../../services/core/auth/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/index.js')>()),
  readOwnerAccount: () => ({ id: 'user_owner', name: 'Owner' }),
}));

import { cloudGroups } from './cloud-account-doors.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import {
  CLOUD_FOLDER_READS,
  createCloudReadDomain,
} from '../../services/core/cloud/cloud-read-capabilities.js';
import {
  confirmFixtureRequest,
  FIXTURE_BROWSER_HEADER,
  stepUpFixtureRoutes,
} from './step-up-fixture.js';

/** The owner's made-up password, which the step-up fixture's check accepts. */
const OWNER_PASSWORD = 'made-up-owner-password';

const server = listeningServer(
  honoGroupListener(
    [
      // `GET /api/cloud/status` is `cloud.link_summary` on the capability mount (DOR-4978).
      capabilityGroup(
        createCloudReadDomain({
          ...CLOUD_FOLDER_READS,
          linkSummary: () => manager.getSummary(),
          spacesEnabled: () => false,
        })
      ),
      ...cloudGroups(),
      stepUpFixtureRoutes({
        ownerId: () => 'user_owner',
        checkPassword: async (password) => (password === OWNER_PASSWORD ? 'ok' : 'wrong'),
      }),
    ],
    {
      before: async (c, next) => {
        const browser = c.req.header(FIXTURE_BROWSER_HEADER);
        c.set('user', {
          userId: 'user_owner',
          credential: 'cookie',
          ...(browser ? { sessionId: browser } : {}),
        });
        await next();
      },
    }
  )
);

const WRITES = [
  ['post', '/api/cloud/link-flows', manager.startLink],
  ['delete', '/api/cloud/link-flows/current', manager.cancelLink],
  ['delete', '/api/cloud/account-link', manager.unlink],
] as const;

beforeEach(() => {
  role.value = 'hub';
  vi.clearAllMocks();
});

describe('linking on a hub', () => {
  it.each(WRITES)(
    'refuses %s %s before it reaches the link manager',
    async (method, path, effect) => {
      const res = await request(server)[method](path).set('Host', 'localhost:4242');
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('hub_linked_by_cloud');
      // First, before the owner bar: an agent hears the same (the mount's `hub-account-link` precheck).
      const agent = await request(server)
        [method](path)
        .set('Host', 'localhost:4242')
        .set('x-dorkos-agent', 'not-a-real-token');
      expect([agent.status, agent.body.code]).toEqual([409, 'hub_linked_by_cloud']);
      expect(effect).not.toHaveBeenCalled();
    }
  );

  it('keeps the reads and the link check open', async () => {
    for (const path of ['/api/cloud/account-link', '/api/cloud/status']) {
      const res = await request(server).get(path).set('Host', 'localhost:4242');
      expect(res.status, path).toBe(200);
    }
    const check = await request(server)
      .post('/api/cloud/account-link/checks')
      .set('Host', 'localhost:4242');
    expect(check.status).toBe(200);
    expect(manager.checkLink).toHaveBeenCalledTimes(1);
  });

  it.each(WRITES)(
    'still reaches the link manager for %s %s on a person`s own computer',
    async (method, path, effect) => {
      role.value = 'computer';
      // Linking is held for the owner to confirm; the confirmed write reaches it.
      await confirmFixtureRequest(
        request(server)[method](path).set('Host', 'localhost:4242'),
        server,
        OWNER_PASSWORD
      );
      expect(effect).toHaveBeenCalledTimes(1);
    }
  );
});
