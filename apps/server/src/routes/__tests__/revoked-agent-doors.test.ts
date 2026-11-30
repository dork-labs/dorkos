/**
 * An agent whose access was turned off meets the gate's own refusal
 * (`permission_blocked`, not approvable) on the doors Wi-Fi batch 1 moved onto
 * the capability mount (DOR-4978), before any handler runs. On purpose: a
 * revoked token reaches nothing above reading. The hand routes answered it
 * `operator_only`, or ran the crash report and the port check. One route per area: the Inbox, push devices, crash reports and the
 * port check.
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
import { notificationReadDomain } from '../../services/notifications/reads/notification-read-capabilities.js';
import { pushDoorDomain } from '../../services/notifications/doors/push-door-capabilities.js';
import { clientErrorDomain } from '../../services/core/telemetry/client-error-capability.js';
import { workbenchPortCheckDomain } from '../../services/core/runtime-doors/port-check-capability.js';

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
      capabilityGroup(notificationReadDomain, {
        notificationReadDeps: { service: { list: ran, markRead: ran, markAllRead: ran } as never },
      }),
      capabilityGroup(pushDoorDomain, {
        pushDoorDeps: { subscriptions: { upsert: ran, remove: ran } as never },
      }),
      capabilityGroup(clientErrorDomain, { clientErrorDeps: { capture: ran } }),
      capabilityGroup(workbenchPortCheckDomain, {
        portCheckDeps: { probe: ran, personalComputer: () => true },
      }),
    ],
    {
      before: async (c, next) => {
        c.set('agentIdentity', REVOKED);
        await next();
      },
    }
  )
);

describe('a revoked agent on the moved doors', () => {
  // The real config store in a throwaway home: the `/api` chain's host guard and
  // session gate read the login setting, which is off on a fresh install.
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'dorkos-revoked-doors-'));
    initConfigManager(home);
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it.each([
    ['patch', '/api/notifications/n-1', { read: true }],
    ['post', '/api/push/subscriptions', { endpoint: 'https://push.example/1', keys: {} }],
    ['post', '/api/errors', { name: 'TypeError' }],
    ['post', '/api/workbench/port-checks', { port: 5173 }],
  ] as const)('%s %s is refused before its handler runs', async (method, path, body) => {
    const res = await request(server)[method](path).send(body);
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
