/**
 * An agent whose access was turned off meets the gate's own refusal
 * (`permission_blocked`, not approvable) on the writes the A1 train's
 * extensions-and-workspaces batch moved onto the capability mount (DOR-4978),
 * before any handler runs. On purpose: a revoked token reaches nothing above
 * reading. The hand routes ran both for it. One route per area: the mini app
 * rescans and a workspace's dev ports. The reads that moved with them still
 * answer it, as every read does.
 *
 * @vitest-environment node
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { initConfigManager } from '../../services/core/config-manager.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import { extensionListDomain } from '../../services/extensions/http-capabilities/extension-list-capabilities.js';
import { workspacesDomain } from '../../services/core/self-description/dorkos-registry.js';

const REVOKED: AgentIdentity = {
  agentPath: '/projects/revoked',
  displayName: 'Revoked',
  createdAt: new Date().toISOString(),
  inactive: 'revoked',
};

const ran = vi.fn();
const server = listeningServer(
  honoGroupListener(
    [
      capabilityGroup(extensionListDomain, {
        extensionPersonDeps: {
          manager: { requestRefresh: ran, listPublic: ran, updateCwd: ran } as never,
          broadcastReloaded: ran,
          personActor: () => ({ actorType: 'user', actorLabel: 'You' }),
        },
      }),
      capabilityGroup(workspacesDomain),
    ],
    {
      before: async (c, next) => {
        c.set('agentIdentity', REVOKED);
        await next();
      },
    }
  )
);

describe('a revoked agent on the moved extension and workspace writes', () => {
  // The real config store in a throwaway home: the `/api` chain's host guard and
  // session gate read the login setting, which is off on a fresh install.
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'dorkos-revoked-doors-t7-'));
    initConfigManager(home);
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it.each([
    ['/api/extensions/rescans', {}],
    ['/api/workspaces/ports', { path: '/projects/revoked' }],
  ] as const)('POST %s is refused before its handler runs', async (path, body) => {
    const res = await request(server).post(path).send(body);
    expect(res.status).toBe(403);
    // The gate's `permission_blocked` refusal, in the HTTP door's fixed words (`gateRefusalProblem`).
    expect(res.body).toMatchObject({
      code: 'forbidden',
      detail: 'This caller’s permissions block this action.',
      approvable: false,
    });
    expect(ran).not.toHaveBeenCalled();
  });
});
