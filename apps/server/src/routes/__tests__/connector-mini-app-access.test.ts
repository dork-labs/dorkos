/**
 * `/api/connectors/mini-app-access` (DOR-3547): only the owner at the app lists
 * or revokes a mini app's access to a connected app, and there is no route
 * here that gives one. Both are capabilities on the mount (DOR-4978), behind
 * the account-decision bar. Driven through the real `/api` chain.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { initConfigManager } from '../../services/core/config-manager.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import {
  connectionAccessDomain,
  type ConnectionAccessDeps,
} from '../../services/connectors/owner-access/owner-access-capabilities.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const target = swappableServer();
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-mini-app-access-'));
beforeAll(() => {
  initConfigManager(configDir);
});
afterAll(() => {
  fs.rmSync(configDir, { recursive: true, force: true });
});

describe('mini app access routes', () => {
  const access = { list: vi.fn(), revoke: vi.fn() };
  const audit = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    access.list.mockReturnValue({ waiting: [], allowed: [] });
    access.revoke.mockReturnValue(true);
    const doors = { miniAppAccess: () => access, audit } as unknown as ConnectionAccessDeps;
    target.mount(
      honoGroupListener(
        capabilityGroup(
          connectionAccessDomain,
          { connectionAccessDeps: doors },
          {
            accountDecision: {
              resolveOwner: () => OWNER,
              loginEnabled: () => false,
              trustedOrigins: () => ['http://localhost:4242'],
            },
          }
        )
      )
    );
  });

  it('lists for the owner at the app', async () => {
    const res = await request(target.server).get('/api/connectors/mini-app-access');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ waiting: [], allowed: [] });
  });

  it('revokes for the owner, and says when nothing was live', async () => {
    const ok = await request(target.server).delete('/api/connectors/mini-app-access/approval-a');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ status: 'revoked', approvalId: 'approval-a' });
    expect(access.revoke).toHaveBeenCalledWith('approval-a');
    // Security: the record names the yes that was taken back.
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'connectors.revoke_mini_app_access',
        target: { type: 'mini-app-access', id: 'approval-a' },
      })
    );
    access.revoke.mockReturnValue(false);
    const gone = await request(target.server).delete('/api/connectors/mini-app-access/approval-a');
    expect(gone.status).toBe(404);
    expect(gone.body.code).toBe('not_found');
    expect(gone.body.detail).toBe('That mini app no longer has this access.');
  });

  it.each([
    ['an agent', { 'x-dorkos-agent': 'agent-a' }],
    ['a program', { authorization: 'Bearer key-a' }],
    ['another site', { origin: 'https://elsewhere.example' }],
  ])('refuses %s, and revokes nothing', async (_who, headers) => {
    const list = await request(target.server).get('/api/connectors/mini-app-access').set(headers);
    const revoke = await request(target.server)
      .delete('/api/connectors/mini-app-access/approval-a')
      .set(headers);
    // A key the gate can't verify is refused there (401), before the bar; the rest at the bar.
    expect(list.status).not.toBe(200);
    expect(revoke.status).toBe(list.status);
    expect(revoke.body.code).toBe(list.body.code);
    expect(access.list).not.toHaveBeenCalled();
    expect(access.revoke).not.toHaveBeenCalled();
  });

  it('has no route that gives a yes', async () => {
    for (const p of ['/api/connectors/mini-app-access', '/api/connectors/mini-app-access/x']) {
      const res = await request(target.server).post(p).send({ decision: 'approve' });
      expect([404, 405]).toContain(res.status);
    }
  });
});
