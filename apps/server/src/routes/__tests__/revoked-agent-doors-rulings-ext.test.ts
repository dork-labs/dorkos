/**
 * An agent whose access was turned off meets the gate's own refusal
 * (`permission_blocked`, not approvable) on removing a chat route, now the
 * `binding_delete` tool's HTTP door (DOR-4978, A1 ruling R6), before anything
 * is removed. The hand route asked nobody who was calling; this is the
 * deliberate tightening the ruling names.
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
import { relayMessageAgentToolsDomain } from '../../services/relay/agent-tools/relay-message-capabilities.js';

const REVOKED: AgentIdentity = {
  agentPath: '/projects/revoked',
  displayName: 'Revoked',
  createdAt: new Date().toISOString(),
  inactive: 'revoked',
};

const removed = vi.fn(async () => true);
const server = listeningServer(
  honoGroupListener(
    capabilityGroup(relayMessageAgentToolsDomain, {
      // The chat routes run, as wherever the hand route was mounted.
      runningServices: () => new Set(['chat-connections'] as const),
      operatorDeps: {
        bindingStore: { getById: () => undefined, delete: removed, getAll: () => [] },
      } as never,
    }),
    {
      before: async (c, next) => {
        c.set('agentIdentity', REVOKED);
        await next();
      },
    }
  )
);

describe('a revoked agent removing a chat route', () => {
  // The real config store in a throwaway home: login off, as on a fresh install.
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'dorkos-revoked-doors-rulings-ext-'));
    initConfigManager(home);
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it('is refused before anything is removed', async () => {
    const res = await request(server).delete('/api/relay/bindings/b-1');
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'forbidden',
      detail: 'This caller’s permissions block this action.',
      approvable: false,
    });
    expect(removed).not.toHaveBeenCalled();
  });
});
