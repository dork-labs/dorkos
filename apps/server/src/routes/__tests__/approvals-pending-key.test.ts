/**
 * Which API keys read the approvals waiting on a person (`approvals.list_pending`), on
 * `GET /api/approvals/pending` and by id alike, behind the reach gate the app runs.
 *
 * The bar is on ANSWERING a card, and widening it to the read would be a different decision than
 * DOR-474 asked for. Pinned so that a later "harden the whole router" change has to argue for it.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { programReachGate } from '../../middleware/program-reach-gate.js';
import { ApprovalService, hashApprovalInput } from '../../services/core/approvals/index.js';
import { pendingApprovalsDomain } from '../../services/core/approvals/doors/approval-pending-capability.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { approvalGroups } from './approval-groups.js';

describe('the approvals waiting on a person, asked for with an API key', () => {
  const target = swappableServer();
  let approvals: ApprovalService;
  let home: string;

  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-pending-key-'));
    initConfigManager(home);
  });
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

  beforeEach(() => {
    approvals = new ApprovalService(createTestDb(), {
      markOffersNow: () => [{ kind: 'outside-text-off', agentId: 'agent-wren', agentName: 'Wren' }],
    });
    approvals.request({
      wholeRequest: { arguments: {} },
      capabilityId: 'marketplace.uninstall',
      inputHash: hashApprovalInput({ name: 'sentry-monitor' }),
      summary: 'Uninstall "sentry-monitor"',
      requestedBy: 'dorkbot',
      markReason: {
        kind: 'reads',
        reads: [{ kind: 'website', host: 'intranet.example.com' }],
        more: 0,
        hold: { switchAgentId: 'agent-wren' },
      },
    });
    installPrograms(
      [
        { id: 'key-all', row: { reach: 'all' } },
        { id: 'key-own', row: { reach: 'own' } },
        { id: 'key-saved', row: { reach: 'own' } },
      ],
      [],
      'key-saved'
    );
  });
  afterEach(() => installProgramReach(null));

  /** The app's routes and `/invoke`, asked with one key. */
  function askedWith(keyId: string) {
    const registry = composeRegistry([pendingApprovalsDomain], {
      logger: noopLogger,
      pendingApprovalDeps: { approvals, resolveProjects: async () => undefined },
    });
    return target.mount(
      honoGroupListener(
        [
          ...approvalGroups(approvals),
          { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
        ],
        {
          before: async (c, next) => {
            c.set('user', keyUser(keyId));
            return programReachGate(c, next);
          },
        }
      )
    );
  }

  const byId = '/api/capabilities/approvals.list_pending/invoke';

  it('shows them to a key that reaches every chat', async () => {
    const app = askedWith('key-all');
    const rest = await request(app).get('/api/approvals/pending');
    expect(rest.status).toBe(200);
    expect(rest.body.approvals).toHaveLength(1);
    const invoked = await request(app).post(byId).send({});
    expect(invoked.status).toBe(200);
    // What the card may offer is a change only a person makes, so no key is shown it.
    expect(rest.body.approvals[0].markReason).toBeDefined();
    expect(rest.text + invoked.text).not.toMatch(/askLess|agent-wren/);
    expect(JSON.stringify(invoked.body)).toContain(rest.body.approvals[0].approvalId);
  });

  it.each([
    ['a key', 'key-own'],
    ['the command line’s saved key', 'key-saved'],
  ])('refuses %s that reaches its own chats only', async (_who, keyId) => {
    const app = askedWith(keyId);
    for (const res of [
      await request(app).get('/api/approvals/pending'),
      await request(app).post(byId).send({}),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
    }
  });
});
