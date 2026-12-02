/**
 * The doors network batch 2 moved onto the capability mount (DOR-4978): the
 * package cache, a held-back package's card, a package's files check and the
 * default agent. An active agent still runs each one, as on the hand routes,
 * because none has a permission area. An agent whose access was turned off now
 * meets the gate's own refusal (`permission_blocked`, not approvable) before
 * any handler runs; the hand routes ran it.
 *
 * @vitest-environment node
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { writeDefaultAgent } from '../config.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import type { MarketplaceMcpDeps } from '../../services/marketplace-mcp/marketplace-mcp-tools.js';
import { marketplaceDoorsDomain } from '../../services/marketplace/doors/marketplace-door-capabilities.js';
import { defaultAgentDomain } from '../../services/core/config/default-agent/default-agent-capability.js';

const ACTIVE: AgentIdentity = {
  agentPath: '/projects/active',
  displayName: 'Active',
  createdAt: new Date().toISOString(),
};
const REVOKED: AgentIdentity = { ...ACTIVE, agentPath: '/projects/revoked', inactive: 'revoked' };

const caller: { identity: AgentIdentity } = { identity: ACTIVE };
const clear = vi.fn(async () => {});
const sweep = vi.fn(async () => ({ removed: [], freedBytes: 0 }));
let home: string;

const server = listeningServer(
  honoGroupListener(
    [
      capabilityGroup(marketplaceDoorsDomain, {
        marketplaceDeps: {
          dorkHome: '/nonexistent-dork-home',
          cache: { clear },
          cacheRetention: { status: vi.fn(), sweep },
          heldBackCards: { approvals: {}, onGranted: vi.fn() },
        } as unknown as MarketplaceMcpDeps,
      }),
      capabilityGroup(defaultAgentDomain, { defaultAgentDeps: { write: writeDefaultAgent } }),
    ],
    {
      before: async (c, next) => {
        c.set('agentIdentity', caller.identity);
        await next();
      },
    }
  )
);

// The real config store in a throwaway home: the `/api` chain's host guard and
// session gate read the login setting, which is off on a fresh install.
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-bookkeeping-doors-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));
beforeEach(() => {
  vi.clearAllMocks();
  caller.identity = ACTIVE;
});

describe('an active agent on the moved doors', () => {
  it('clears and prunes the package cache, as on the hand routes', async () => {
    caller.identity = ACTIVE;
    expect((await request(server).delete('/api/marketplace/cache')).status).toBe(204);
    const pruned = await request(server).post('/api/marketplace/cache/prune').send({});
    expect([pruned.status, pruned.body]).toEqual([200, { removed: [], freedBytes: 0 }]);
    expect([clear.mock.calls.length, sweep.mock.calls.length]).toEqual([1, 1]);
  });

  // Past the gate, each handler answers with its own refusal: nothing is held back or
  // installed in this home.
  it('asks about a held-back package and checks a package’s files, as on the hand routes', async () => {
    const review = await request(server).post('/api/marketplace/held-back/some-pack/review');
    expect([review.status, review.body.code, review.body.detail]).toEqual([
      409,
      'conflict',
      'This package has nothing to review right now.',
    ]);
    const check = await request(server)
      .post('/api/marketplace/packages/some-pack/check-files')
      .send({});
    expect([check.status, check.body.code, check.body.detail]).toEqual([
      404,
      'not_found',
      "That package isn't installed here.",
    ]);
  });

  it('sets the default agent, as on the hand route', async () => {
    caller.identity = ACTIVE;
    const res = await request(server)
      .put('/api/config/agents/defaultAgent')
      .send({ value: '  scout  ' });
    expect([res.status, res.body]).toEqual([200, { success: true, defaultAgent: 'scout' }]);
    expect(configManager.get('agents')?.defaultAgent).toBe('scout');
  });
});

describe('a revoked agent on the moved doors', () => {
  it.each([
    ['delete', '/api/marketplace/cache', undefined],
    ['post', '/api/marketplace/cache/prune', {}],
    ['post', '/api/marketplace/held-back/some-pack/review', undefined],
    ['post', '/api/marketplace/packages/some-pack/check-files', {}],
    ['put', '/api/config/agents/defaultAgent', { value: 'scout' }],
  ] as const)('%s %s is refused before its handler runs', async (method, path, body) => {
    caller.identity = REVOKED;
    const before = configManager.get('agents')?.defaultAgent;
    const res = await request(server)[method](path).send(body);
    expect(res.status).toBe(403);
    // The gate's `permission_blocked` refusal, in the HTTP door's fixed words (`gateRefusalProblem`).
    expect(res.body).toMatchObject({
      code: 'forbidden',
      detail: 'This caller’s permissions block this action.',
      approvable: false,
    });
    expect([clear.mock.calls.length, sweep.mock.calls.length]).toEqual([0, 0]);
    expect(configManager.get('agents')?.defaultAgent).toBe(before);
  });
});
