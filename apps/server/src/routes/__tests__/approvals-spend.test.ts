/**
 * A paid-run card answers only to a person in DorkOS (DOR-4204 PR 2, Security
 * Must 2): Allow once, from the owner at the app, re-checked against the limit
 * at the tap. Never Always, never from a network sign-in, never from an agent.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { user } from '@dorkos/db';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { initConfigManager } from '../../services/core/config-manager.js';
import { initAuth } from '../../services/core/auth/index.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { ApprovalService, hashApprovalInput } from '../../services/core/approvals/index.js';
import { AGENT_IDENTITY_HEADER } from '../../lib/http/agent-identity-header.js';
import { eventFanOut } from '../../services/core/event-fan-out.js';
import type { ActivityService } from '../../services/record/activity/activity-service.js';
import { approvalAnswerGroups } from './approval-groups.js';
import { createStepUpRoutes } from '../step-up.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { createPermissionWorld } from '../../services/core/permissions/__tests__/permission-fixtures.js';

const LIMIT_RECEIPT = 'The monthly limit was reached. Nothing was spent.';

// A real, throwaway config and sign-in store: no module stands in for either.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-approvals-spend-'));
beforeAll(() => {
  initConfigManager(home);
});
afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe('a paid-run card', () => {
  const target = swappableServer();
  const network = { on: false };
  let approvals: ApprovalService;
  let tapRefusal: string | null;
  let app: Server;
  let groups: ReturnType<typeof approvalAnswerGroups>;
  let loginOn: boolean;

  beforeEach(() => {
    network.on = false;
    tapRefusal = null;
    const db = createTestDb();
    initAuth(db, home);
    // The first account is the owner; a later one is a teammate.
    db.insert(user)
      .values([
        { id: 'owner', name: 'Owner', email: 'owner@example.test', createdAt: new Date(1) },
        {
          id: 'teammate',
          name: 'Teammate',
          email: 'teammate@example.test',
          createdAt: new Date(2),
        },
      ])
      .run();
    approvals = new ApprovalService(db, {
      describeCapability: () => ({ title: 'Run a connected app action', tier: 'observe' }),
    });
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    loginOn = false;
    groups = approvalAnswerGroups(approvals, {
      activity: { emit: async () => undefined } as unknown as ActivityService,
      permissions: createPermissionWorld({ preset: 'full', agents: [] }).service,
      isLoginEnabled: () => loginOn,
      spending: { tapRefusal: () => tapRefusal },
    });
    app = target.mount(
      honoGroupListener(groups, {
        before: async (c, next) => {
          // Marked as the network listener marks a request it accepted.
          if (network.on) markIngress(c.env.incoming, 'lan');
          // This computer has an owner, so an answer is theirs once signed in.
          c.set('user', { userId: 'owner', credential: 'cookie', sessionId: 'sess-owner' });
          await next();
        },
      })
    );
  });

  afterEach(() => vi.restoreAllMocks());

  function spendCard() {
    return approvals.request({
      wholeRequest: { arguments: {} },
      capabilityId: 'connectors.execute_read',
      inputHash: hashApprovalInput({ query: 'Northwind pricing' }),
      summary: 'Acme Search: Search the web for "Northwind pricing".',
      requestedBy: 'kestrel',
      serviceAction: {
        serviceId: 'tavily',
        serviceName: 'Acme Search',
        accountLabel: 'Work',
        actionName: 'Search the web',
        details: [],
        keptCardBecause: 'spend',
        spend: {
          priceMicro: '300000',
          priceSource: 'person',
          limitMicro: '1000000',
          leftMicro: '200000',
          currency: 'USD',
        },
      },
    });
  }

  const grant = (id: string, body: object = { answer: 'once' }) =>
    request(app).post(`/api/approvals/${id}/decision`).send(body);

  it('is allowed once by the person at the app', async () => {
    const card = spendCard();
    expect((await grant(card.approvalId)).status).toBe(200);
  });

  it('is never answered from a network sign-in', async () => {
    const card = spendCard();
    network.on = true;
    const res = await grant(card.approvalId);
    expect(res.status).toBe(403);
    expect(approvals.answerScope(card.approvalId)).toBeDefined();
  });

  it('is never allowed always: the limit is what "always" means for money', async () => {
    const card = spendCard();
    const res = await grant(card.approvalId, { answer: 'always' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'always_not_offered' });
    expect(approvals.answerScope(card.approvalId)).toBeDefined();
  });

  it('is never answered by an agent', async () => {
    const card = spendCard();
    const res = await request(app)
      .post(`/api/approvals/${card.approvalId}/decision`)
      .set(AGENT_IDENTITY_HEADER, 'agent-token')
      .send({ answer: 'once' });
    expect(res.status).toBe(403);
  });

  it('is refused at the tap when the limit no longer fits, and nothing is spent (spec §4.4)', async () => {
    const card = spendCard();
    tapRefusal = LIMIT_RECEIPT;
    const res = await grant(card.approvalId);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'spend_limit_reached', detail: LIMIT_RECEIPT });
    expect(
      approvals.consume(card.token, {
        capabilityId: 'connectors.execute_read',
        inputHash: hashApprovalInput({ query: 'Northwind pricing' }),
      }).outcome
    ).not.toBe('granted');
  });

  it('is never answered by a signed-in person who does not own this DorkOS', async () => {
    const card = spendCard();
    loginOn = true;
    const asUser = (userId: string) =>
      target.mount(
        honoGroupListener(groups, {
          before: async (c, next) => {
            c.set('user', { userId, credential: 'cookie', sessionId: `sess-${userId}` });
            await next();
          },
        })
      );
    const teammate = await request(asUser('teammate'))
      .post(`/api/approvals/${card.approvalId}/decision`)
      .send({ answer: 'once' });
    expect(teammate.status).toBe(403);
    expect(teammate.body).toMatchObject({ code: 'owner_only' });
    expect(approvals.answerScope(card.approvalId)?.state).toBe('pending');
    const owner = await request(asUser('owner'))
      .post(`/api/approvals/${card.approvalId}/decision`)
      .send({ answer: 'once' });
    expect(owner.status).toBe(200);
  });

  // Where remote confirmation (DOR-3648) meets the paid-run bars: a remote yes is
  // held for the owner's password like any other, and the bars run again when
  // it is confirmed, because the limit can be used up while the sheet is open.
  describe('answered over Remote Access', () => {
    const ORIGIN = 'http://localhost:4242';
    const PASSWORD = 'made-up confirmation password';
    const remote = () =>
      target.mount(
        honoGroupListener(
          [
            ...groups,
            {
              path: '/api/step-up',
              routes: createStepUpRoutes({
                ownerId: () => 'owner',
                checkPassword: async (password) => (password === PASSWORD ? 'ok' : 'wrong'),
                minPasswordLength: async () => 8,
                setOwnerPassword: async () => undefined,
                trustedOrigins: () => [ORIGIN],
              }),
            },
          ],
          {
            before: async (c, next) => {
              markIngress(c.env.incoming, 'own-tunnel');
              c.set('user', {
                userId: 'owner',
                credential: 'cookie',
                sessionId: 'browser-a',
                route: 'tunnel',
              });
              await next();
            },
          }
        )
      );
    const askRemotely = (server: Server, id: string) =>
      request(server)
        .post(`/api/approvals/${id}/decision`)
        .set('Origin', ORIGIN)
        .send({ answer: 'once' });
    const confirm = (server: Server, heldActionId: string) =>
      request(server)
        .post(`/api/step-up/${heldActionId}/password`)
        .set('Origin', ORIGIN)
        .send({ password: PASSWORD });

    afterEach(() => resetHeldStepUpsForTests());

    it('holds a paid Allow once for the password, then runs it', async () => {
      const card = spendCard();
      const server = remote();
      const held = await askRemotely(server, card.approvalId);
      expect(held.status).toBe(428);
      expect(approvals.answerScope(card.approvalId)?.state).toBe('pending');
      const done = await confirm(server, held.body.heldActionId);
      expect(done.body).toMatchObject({ ok: true, status: 200 });
      expect(approvals.answerScope(card.approvalId)?.state).toBe('granted');
    });

    it('re-checks the limit at the confirmation: used up meanwhile, nothing is spent', async () => {
      const card = spendCard();
      const server = remote();
      const held = await askRemotely(server, card.approvalId);
      expect(held.status).toBe(428);
      tapRefusal = LIMIT_RECEIPT;
      const done = await confirm(server, held.body.heldActionId);
      expect(done.body).toMatchObject({ status: 409, result: { code: 'spend_limit_reached' } });
      expect(approvals.answerScope(card.approvalId)?.state).not.toBe('granted');
    });
  });
});
