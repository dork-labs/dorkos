/**
 * A person's answers to approvals on both of their doors: each capability's own path and `/invoke`
 * (DOR-5542). Who may answer, what the network may say, and what a confirmed yes is checked against
 * are the same on both.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvals as approvalRows, eq, user, type Db } from '@dorkos/db';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { initAuth } from '../../services/core/auth/index.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { eventFanOut } from '../../services/core/event-fan-out.js';
import { createPermissionWorld } from '../../services/core/permissions/__tests__/permission-fixtures.js';
import { markIngress, type IngressKind } from '../../services/core/remote/ingress-mark.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { createStepUpRoutes } from '../step-up.js';
import { approvalGroups, approvalInvokeGroup, boundTo } from './approval-groups.js';

const ORIGIN = 'http://localhost:4242';
const PASSWORD = 'made-up confirmation password';
const KESTREL = '/made-up/kestrel';
const RECEIPT = 'Your monthly limit is used up.';
const DOORS = ['rest', 'invoke'] as const;
type Door = (typeof DOORS)[number];
const VERBS = ['decision', 'dismiss-suggestion', 'ask-again'] as const;
type Verb = (typeof VERBS)[number];
const IDS: Record<Verb, string> = {
  decision: 'approvals.answer_approval',
  'dismiss-suggestion': 'approvals.dismiss_suggestion',
  'ask-again': 'approvals.ask_again',
};

const target = swappableServer();
let home: string;
let db: Db;
let approvals: ApprovalService;
let world: ReturnType<typeof createPermissionWorld>;
let tapRefusal: string | null;
let login: boolean;
let caller: Record<string, unknown> | undefined;
let ingress: IngressKind | undefined;
let answered: string[];

const cookie = (userId = 'owner') => ({ userId, credential: 'cookie', sessionId: `s-${userId}` });

/** Serve both doors and the confirmation sheet to `caller`. */
function serve() {
  target.mount(
    honoGroupListener(
      [
        ...approvalGroups(approvals, {
          isLoginEnabled: () => login,
          permissions: world.service,
          spending: { tapRefusal: () => tapRefusal },
          activity: {
            emit: async (event: { eventType: string }) => void answered.push(event.eventType),
          } as never,
        }),
        approvalInvokeGroup(approvals),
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
          if (ingress) markIngress(c.env.incoming, ingress);
          if (caller) c.set('user', caller as never);
          await next();
        },
      }
    )
  );
  return target.server;
}

/** One answer through one door. */
function send(
  door: Door,
  id: string,
  body?: unknown,
  { verb = 'decision', headers = {} }: { verb?: Verb; headers?: Record<string, string> } = {}
) {
  const input = verb === 'decision' ? { id, decision: body } : { id };
  const call =
    door === 'rest'
      ? request(serve()).post(`/api/approvals/${id}/${verb}`)
      : request(serve()).post(`/api/capabilities/${IDS[verb]}/invoke`);
  return call
    .set({ Origin: ORIGIN, ...headers })
    .send((door === 'rest' ? (body ?? {}) : input) as object);
}
const confirm = (heldId: string) =>
  request(serve())
    .post(`/api/step-up/${heldId}/password`)
    .set('Origin', ORIGIN)
    .send({ password: PASSWORD });

const card = (extra: object = {}) =>
  approvals.request({
    capabilityId: 'rooms.create',
    ...boundTo({ title: 'notes' }),
    summary: 'Open a room.',
    requestedBy: 'Kestrel',
    requestedByPath: KESTREL,
    area: 'rooms',
    ...extra,
  }).approvalId;
const paidCard = () =>
  card({
    capabilityId: 'connectors.execute_read',
    serviceAction: {
      serviceId: 'made-up',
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
const stateOf = (id: string) => approvals.answerScope(id)?.state;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-approval-doors-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  db = createTestDb();
  initAuth(db, home);
  db.insert(user)
    .values([
      { id: 'owner', name: 'Owner', email: 'owner@example.test', createdAt: new Date(1) },
      { id: 'mate', name: 'Teammate', email: 'mate@example.test', createdAt: new Date(2) },
    ])
    .run();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  approvals = new ApprovalService(db, {
    describeCapability: () => ({ title: 'Open a room', tier: 'act' }),
  });
  world = createPermissionWorld({
    preset: 'full',
    agents: [{ id: 'kestrel', name: 'kestrel', displayName: 'Kestrel', projectPath: KESTREL }],
  });
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  [tapRefusal, login, caller, ingress, answered] = [null, true, cookie(), undefined, []];
});
afterEach(() => {
  resetHeldStepUpsForTests();
  resetAuditTrail();
  vi.restoreAllMocks();
});

describe('an answer from the network', () => {
  beforeEach(() => {
    ingress = 'lan';
    login = false;
  });

  async function expectRefused(door: Door, body: unknown) {
    const id = card();
    const res = await send(door, id, body);
    expect([res.status, res.body.code]).toEqual([403, 'not_from_network']);
    expect(res.body.heldActionId).toBeUndefined();
    expect(stateOf(id)).toBe('pending');
  }
  async function expectTaken(door: Door) {
    const id = card();
    expect((await send(door, id, { answer: 'deny' })).status).toBe(200);
    expect(stateOf(id)).toBe('denied');
  }

  it('refuses a yes on the REST path', () => expectRefused('rest', { answer: 'once' }));
  it('refuses a yes on /invoke', () => expectRefused('invoke', { answer: 'once' }));
  it('refuses a body it cannot read on the REST path', () => expectRefused('rest', { answer: 7 }));
  it('refuses a body it cannot read on /invoke', () => expectRefused('invoke', { answer: 7 }));
  it('refuses a no that carries words on the REST path', () =>
    expectRefused('rest', { answer: 'deny', reason: 'Do this instead.' }));
  it('refuses a no that carries words on /invoke', () =>
    expectRefused('invoke', { answer: 'deny', reason: 'Do this instead.' }));
  it('takes a plain no on the REST path', () => expectTaken('rest'));
  it('takes a plain no on /invoke', () => expectTaken('invoke'));
});

describe.each(DOORS)('who may answer, on %s', (door) => {
  it.each([
    [
      'an agent',
      () => ({ 'X-DorkOS-Agent': 'agent-token' }),
      403,
      'Approvals are decided by a person in DorkOS, not by an agent',
    ],
    [
      'the caller holding the approval token',
      () => ({ 'X-DorkOS-Approval': 'made-up-token' }),
      403,
      'The caller holding an approval token cannot also decide that approval',
    ],
    [
      'an API key',
      () => {
        caller = { userId: 'owner', credential: 'api-key', credentialId: 'key-1' };
        return {};
      },
      403,
      'Answer this inside DorkOS, signed in. An API key can’t answer for you.',
    ],
    [
      'nobody signed in',
      () => {
        caller = undefined;
        return {};
      },
      401,
      'Sign in to DorkOS to decide an approval',
    ],
  ] as const)('refuses %s on every answer, and runs nothing', async (_who, as, status, detail) => {
    const headers = as();
    const id = card();
    for (const verb of VERBS) {
      const res = await send(door, id, { answer: 'deny' }, { verb, headers });
      expect([verb, res.status, res.body.detail]).toEqual([verb, status, detail]);
    }
    expect(stateOf(id)).toBe('pending');
    expect(answered).toEqual([]);
  });

  it('runs nothing for a call from another site', async () => {
    const id = card();
    const headers = { Origin: 'https://elsewhere.example.test' };
    const res = await send(door, id, { answer: 'deny' }, { headers });
    expect(res.status).toBe(403);
    expect(stateOf(id)).toBe('pending');
  });
});

describe.each(DOORS)('a yes from away, on %s', (door) => {
  beforeEach(() => {
    ingress = 'own-tunnel';
  });

  it('waits for the person to confirm it, then runs once', async () => {
    const id = card();
    const held = await send(door, id, { answer: 'once' });
    expect([held.status, held.body.code]).toEqual([428, 'step_up_required']);
    expect(stateOf(id)).toBe('pending');
    expect((await confirm(held.body.heldActionId)).body).toMatchObject({ ok: true, status: 200 });
    expect(stateOf(id)).toBe('granted');
    expect(answered).toEqual(['permission.answered']);
  });

  it('grants nothing when the card changed while it was confirmed', async () => {
    const id = card();
    const held = await send(door, id, { answer: 'always' });
    expect(held.status).toBe(428);
    db.update(approvalRows)
      .set({ summary: 'Open another room.' })
      .where(eq(approvalRows.id, id))
      .run();
    expect((await confirm(held.body.heldActionId)).body.code).toBe('precondition_failed');
    expect(stateOf(id)).toBe('pending');
    expect(world.agents.get('kestrel')?.permissions).toBeUndefined();
  });

  it('declines a paid run whose limit was used up while it was confirmed', async () => {
    const id = paidCard();
    const held = await send(door, id, { answer: 'once' });
    expect(held.status).toBe(428);
    tapRefusal = RECEIPT;
    expect((await confirm(held.body.heldActionId)).body).toMatchObject({
      status: 409,
      result: { code: 'spend_limit_reached', detail: RECEIPT },
    });
    expect(stateOf(id)).toBe('denied');
  });
});

describe.each(DOORS)('a paid run, on %s', (door) => {
  beforeEach(() => {
    caller = cookie('mate');
  });

  it('takes a yes from the owner alone, and a no from anyone signed in', async () => {
    const id = paidCard();
    const yes = await send(door, id, { answer: 'once' });
    expect([yes.status, yes.body.code]).toEqual([403, 'owner_only']);
    expect(stateOf(id)).toBe('pending');
    tapRefusal = RECEIPT;
    expect((await send(door, id, { answer: 'deny' })).status).toBe(200);
    expect(stateOf(id)).toBe('denied');
  });
});

it('runs an Always allow from each door one after the other, so the loser undoes nothing', async () => {
  login = false;
  caller = undefined;
  db.delete(user).run();
  const id = card();
  const setAgent = world.service.setAgent.bind(world.service);
  let arrived = 0;
  let bothHere!: () => void;
  const barrier = new Promise<void>((resolve) => (bothHere = resolve));
  vi.spyOn(world.service, 'setAgent').mockImplementation(async (...args) => {
    if (args[1].surface === 'request-card') {
      if (++arrived === 2) bothHere();
      await Promise.race([barrier, new Promise((r) => setTimeout(r, 100))]);
    }
    return setAgent(...args);
  });
  const server = serve();
  const answers = await Promise.all([
    request(server).post(`/api/approvals/${id}/decision`).send({ answer: 'always' }),
    request(server)
      .post('/api/capabilities/approvals.answer_approval/invoke')
      .send({ id, decision: { answer: 'always' } }),
  ]);
  expect(answers.map((res) => res.status).sort()).toEqual([200, 409]);
  expect(world.agents.get('kestrel')?.permissions).toEqual({
    actions: { 'rooms.create': 'allowed' },
  });
});

it.each(DOORS)('keeps the words of a no out of the audit trail, on %s', async (door) => {
  const id = card();
  await send(door, id, { answer: 'deny', reason: 'made-up private words' });
  const rows = JSON.stringify(db.$client.prepare('select * from audit_events').all());
  expect(stateOf(id)).toBe('denied');
  // The call is recorded, by its route on one door and by its id on the other.
  expect(rows).toContain(door === 'rest' ? '/api/approvals/:id/decision' : IDS.decision);
  expect(rows).not.toContain('made-up private words');
  expect(rows).not.toContain('Open a room.');
});
