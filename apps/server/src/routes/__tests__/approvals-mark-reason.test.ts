/**
 * Who gets the names in a card's reason (spec `fewer-asks` §8.4): the person, on their own read and
 * on the live event, and nobody else. An agent reading what waits, and the card a chat's stream
 * carries, get the kinds of place alone. What the card may offer goes to the person's own read
 * alone, and from a device that can't make the change, only that there is one to make elsewhere.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ApprovalMarkOffer, ApprovalMarkReason } from '@dorkos/shared/approval-schemas';
import { AGENT_IDENTITY_HEADER } from '../../lib/http/agent-identity-header.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { eventFanOut } from '../../services/core/event-fan-out.js';
import { operatorAudience } from '../../services/notifications/notification-entitlement.js';
import { createApprovalsRoutes } from '../approvals.js';

const NAMED: ApprovalMarkReason = {
  kind: 'reads',
  reads: [
    { kind: 'code-host', host: 'github.com', repo: 'acme/private-plans' },
    { kind: 'website', host: 'intranet.example.com' },
    { kind: 'mcp-server', server: 'payroll' },
  ],
  more: 1,
};
const KINDS: ApprovalMarkReason = {
  kind: 'reads',
  reads: [{ kind: 'code-host' }, { kind: 'website' }, { kind: 'mcp-server' }],
  more: 1,
};

const OFFERS: ApprovalMarkOffer[] = [
  { kind: 'trust-pick', connectionId: 'conn-linear', toolkit: 'linear', app: 'Linear' },
  { kind: 'outside-text-off', agentId: 'agent-wren', agentName: 'Wren' },
];

const target = swappableServer();
let approvals: ApprovalService;
let approvalId: string;
let app: ReturnType<typeof target.mount>;
const broadcast = vi.spyOn(eventFanOut, 'broadcast');

// The `/api` chain's session gate reads the login setting: off, as on a fresh install.
let dorkHome: string;
beforeAll(() => {
  dorkHome = mkdtempSync(path.join(os.tmpdir(), 'dork-mark-reason-'));
  initConfigManager(dorkHome);
});
beforeEach(() => {
  broadcast.mockReset().mockImplementation(() => {});
  approvals = new ApprovalService(createTestDb(), { markOffersNow: () => OFFERS });
  approvalId = approvals.request({
    capabilityId: 'connectors.execute_write',
    inputHash: 'h',
    summary: 'Send an email',
    markReason: { ...NAMED, hold: { switchAgentId: 'agent-wren' } },
  }).approvalId;
  const routes = createApprovalsRoutes(approvals, { isLoginEnabled: () => false });
  app = target.mount(
    honoGroupListener(
      { path: '/api/approvals', routes },
      {
        before: async (c, next) => {
          if (c.req.header('x-test-via') === 'lan') {
            markIngress(c.env.incoming, 'lan');
            c.set('user', { userId: 'owner', credential: 'cookie' });
          }
          await next();
        },
      }
    )
  );
});
afterAll(() => {
  vi.restoreAllMocks();
  rmSync(dorkHome, { recursive: true, force: true });
});

describe('the names in a card’s reason', () => {
  it('reach the person reading what waits', async () => {
    const res = await request(app).get('/api/approvals/pending');
    expect(res.body.approvals[0].markReason).toEqual(NAMED);
  });

  it('never reach an agent reading what waits', async () => {
    const res = await request(app)
      .get('/api/approvals/pending')
      .set(AGENT_IDENTITY_HEADER, 'any-token');
    expect(res.status).toBe(200);
    expect(res.body.approvals[0].markReason).toEqual(KINDS);
    expect(res.text).not.toMatch(/private-plans|intranet|payroll|github/);
  });

  it('go out on the live event, to the person’s audience alone', () => {
    const [name, card, audience] = broadcast.mock.calls[0]!;
    expect(name).toBe('approval_pending');
    expect(card).toMatchObject({ markReason: NAMED });
    expect(audience).toBe(operatorAudience);
  });

  it('are not on the card a chat’s stream carries', () => {
    expect(approvals.getPending(approvalId)!.markReason).toEqual(KINDS);
  });
});

describe('what a card may offer', () => {
  it('reaches the person at this computer', async () => {
    const res = await request(app).get('/api/approvals/pending');
    expect(res.body.approvals[0].askLess).toEqual({ offers: OFFERS });
  });

  it('is only a flag for the person on the network, where the change is refused', async () => {
    const res = await request(app).get('/api/approvals/pending').set('x-test-via', 'lan');
    expect(res.body.approvals[0].markReason).toEqual(NAMED);
    expect(res.body.approvals[0].askLess).toEqual({ offers: [], onlyAtThisComputer: true });
    expect(res.text).not.toMatch(/conn-linear|agent-wren/);
  });

  it('never reaches an agent, the live event or a chat’s stream', async () => {
    const agent = await request(app)
      .get('/api/approvals/pending')
      .set(AGENT_IDENTITY_HEADER, 'any-token');
    expect(agent.body.approvals).toHaveLength(1);
    const others = [agent.body.approvals[0], broadcast.mock.calls[0]![1]];
    for (const card of [...others, approvals.getPending(approvalId)]) {
      expect(card).toMatchObject({ approvalId });
      expect(JSON.stringify(card)).not.toMatch(/askLess|conn-linear|agent-wren/);
    }
  });
});
