/**
 * `DELETE /api/connectors/holds/:holdId` (spec `trusted-by-default-flip`
 * §5.6): a person or another agent cancels an agent's held action; the agent
 * that asked cannot. Driven through the real `/api` chain and identity
 * middleware, so who is cancelling is read exactly as production reads it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ATLAS_TOKEN = 'tok_atlas';
const SCOUT_TOKEN = 'tok_scout';
const IDENTITIES: Record<string, { agentPath: string; displayName: string; createdAt: string }> = {
  [ATLAS_TOKEN]: { agentPath: '/agents/atlas', displayName: 'Atlas', createdAt: '2026-10-01' },
  [SCOUT_TOKEN]: { agentPath: '/agents/scout', displayName: 'Scout', createdAt: '2026-10-01' },
};

vi.mock('../../services/core/agent-identity/agent-identity-service.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../services/core/agent-identity/agent-identity-service.js')
  >()),
  getAgentIdentityService: () => ({
    resolve: async (token: string) => IDENTITIES[token] ?? null,
  }),
}));

vi.mock('../../lib/logger.js', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// The `/api` chain reads config (login, the host allowlist); nothing is set.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));

import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { connectorHoldDomain } from '../../services/connectors/execution/hold-capabilities.js';
import { DestructiveHoldService } from '../../services/connectors/execution/destructive-hold.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { CapabilityDeps } from '../../services/core/capabilities/index.js';

const target = swappableServer();

let holds: DestructiveHoldService;
let holdId: string;
let ended: Promise<unknown>;

beforeEach(async () => {
  holds = new DestructiveHoldService({
    activity: { tryEmit: async () => true, listByEventTypes: async () => [] },
    notify: vi.fn(async () => ({ notification: {}, deduped: false })) as never,
    push: vi.fn(),
  });
  const started = await holds.start({
    requester: { agentPath: '/agents/scout', name: 'Scout', sessionId: 'session-scout' },
    action: { actionName: 'Delete message', serviceName: 'Gmail' },
  });
  if (!started) throw new Error('The hold did not start.');
  ({ holdId, ended } = started);
  target.mount(
    honoGroupListener(
      capabilityGroup(connectorHoldDomain, {
        connectorExecutionDeps: { holds },
      } as unknown as Partial<CapabilityDeps>)
    )
  );
});

function cancel(id: string, headers: Record<string, string> = {}) {
  return request(target.server).delete(`/api/connectors/holds/${id}`).set(headers);
}

describe('DELETE /api/connectors/holds/:holdId', () => {
  it('lets a person cancel, and the action never runs', async () => {
    const res = await cancel(holdId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'cancelled', holdId });
    await expect(ended).resolves.toEqual({ outcome: 'cancelled', by: 'A person' });
  });

  it('lets another agent cancel, named as itself', async () => {
    const res = await cancel(holdId, { 'x-dorkos-agent': ATLAS_TOKEN });
    expect(res.status).toBe(200);
    await expect(ended).resolves.toEqual({ outcome: 'cancelled', by: 'Atlas' });
  });

  it('refuses the agent that asked for the action', async () => {
    const res = await cancel(holdId, { 'x-dorkos-agent': SCOUT_TOKEN });
    expect(res.status).toBe(403);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({ code: 'forbidden' });
    expect(res.body).not.toHaveProperty('error');
    // Still waiting: a person can still cancel it.
    expect(holds.cancel(holdId, { kind: 'person' })).toEqual({ ok: true });
  });

  it('answers 404 for an action that is not waiting', async () => {
    const res = await cancel('no-such-hold');
    expect(res.status).toBe(404);
    // Its own code, never the bare `not_found` a missing route answers.
    expect(res.body).toMatchObject({ code: 'hold_not_waiting' });
  });
});
