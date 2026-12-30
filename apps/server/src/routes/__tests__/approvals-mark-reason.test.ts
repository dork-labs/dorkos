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
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { pendingApprovalsDomain } from '../../services/core/approvals/doors/approval-pending-capability.js';
import { projectsOfFolders } from '../../services/projects/project-registry.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { approvalGroups } from './approval-groups.js';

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
/** The list by its id, beside its own path. */
const byId = () => ({
  path: '/api/capabilities',
  routes: createCapabilitiesInvokeRoutes(
    composeRegistry([pendingApprovalsDomain], {
      logger: noopLogger,
      pendingApprovalDeps: { approvals, resolveProjects: projectsOfFolders },
    })
  ),
});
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
    wholeRequest: { arguments: {} },
    capabilityId: 'connectors.execute_write',
    inputHash: 'h',
    summary: 'Send an email',
    markReason: { ...NAMED, hold: { switchAgentId: 'agent-wren' } },
  }).approvalId;
  app = target.mount(
    honoGroupListener([...approvalGroups(approvals, { isLoginEnabled: () => false }), byId()], {
      before: async (c, next) => {
        if (c.req.header('x-test-via') === 'lan') {
          markIngress(c.env.incoming, 'lan');
          c.set('user', { userId: 'owner', credential: 'cookie' });
        }
        await next();
      },
    })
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

describe.each([
  'rooms.post',
  'rooms.post_message',
  'rooms.reply_in_thread',
  'rooms.open_canvas_document',
  'rooms.change_canvas_document',
])('the words of a held message (%s)', (capabilityId) => {
  const WORDS = 'The offer letter goes out on Friday.';
  let id: string;
  beforeEach(() => {
    broadcast.mockClear();
    id = approvals.request({
      wholeRequest: { arguments: {} },
      capabilityId,
      inputHash: capabilityId,
      summary: 'Post to a room',
      detail: WORDS,
    }).approvalId;
  });
  /** The card as the list gives it, on its path and by its id. */
  const read = async (agent: boolean) => {
    const reads = [
      request(app).get('/api/approvals/pending'),
      request(app).post('/api/capabilities/approvals.list_pending/invoke').send({}),
    ];
    const answers = await Promise.all(
      reads.map((each) => (agent ? each.set(AGENT_IDENTITY_HEADER, 'any-token') : each))
    );
    return answers.map(({ body }) =>
      (body.approvals ?? body.result.approvals).find(
        (card: { approvalId: string }) => card.approvalId === id
      )
    );
  };

  it('reach the person, on their read and the live event', async () => {
    for (const card of await read(false)) expect(card).toMatchObject({ detail: WORDS });
    expect(broadcast.mock.calls[0]!.slice(1)).toEqual([
      expect.objectContaining({ approvalId: id, detail: WORDS }),
      operatorAudience,
    ]);
  });

  it('never reach an agent or a chat’s stream, which are told they were left out', async () => {
    for (const card of [...(await read(true)), approvals.getPending(id)]) {
      expect(card).toMatchObject({ approvalId: id, detailWithheld: true });
      expect(JSON.stringify(card)).not.toContain('offer letter');
    }
  });
});

it('any other action’s detail still reaches every reader', async () => {
  const id = approvals.request({
    wholeRequest: { arguments: {} },
    capabilityId: 'operator.config_patch',
    inputHash: 'c',
    summary: 'Change settings',
    detail: 'ui.theme: dark',
  }).approvalId;
  expect(approvals.getPending(id)).toMatchObject({ detail: 'ui.theme: dark' });
});
