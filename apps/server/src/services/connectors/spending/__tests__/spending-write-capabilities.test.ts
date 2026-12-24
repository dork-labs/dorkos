/**
 * The spend limit and an app's price on the capability mount (DOR-4978): every caller hears what
 * the hand routes told it, on the REST path and on `/invoke` (Security condition 3), and a raise
 * holds for "Confirm it's you" with the hand routes' own `428` body, held statement and audit
 * rows (conditions 8 and 9). The hand route is rebuilt here exactly as `routes/connector-spending.ts`
 * ran it (the owner bar, then `holdForStepUp`), as the oracle. Behind the real chain, a real owner,
 * real sign-ins and the real step-up routes.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { readJsonBody, sendProblem } from '@dorkos/http-kit';

import type { ApiEnv } from '../../../../http/api-chain.js';
import { honoRequestFacts } from '../../../../http/request-facts.js';
import type { AccountIds } from '../../../record/audit/account-ids.js';
import type { AuditLog } from '../../../record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import {
  peekHeldStepUp,
  resetHeldStepUpsForTests,
} from '../../../core/auth/step-up/step-up-holds.js';
import { composeRegistry, StepUpRequired } from '../../../core/capabilities/index.js';
import { createCapabilityHttpRoutes } from '../../../../routes/capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../../../../routes/capabilities-invoke.js';
import { problemRefusalUnlessOwner } from '../../../../routes/cloud-owner-bar.js';
import { holdForStepUp } from '../../../../routes/step-up-guard.js';
import { frontDoorStepUpHarness } from '../../../../routes/__tests__/front-door-step-up-harness.js';
import { spendingDomain } from '../spending-read-capability.js';
import { initConnectorSpending } from '../spending-port.js';
import { SpendingStore } from '../spending-store.js';
import { limitMoney } from '../spend-copy.js';

const WORDING = {
  personOnly: 'Only a person can change spending, in the DorkOS app.',
  action: 'change spending',
};

let store: SpendingStore;
const lines: string[] = [];

/** The hand route's raise, as `routes/connector-spending.ts` ran it. */
const hand = new Hono<ApiEnv>();
hand.put('/limit', async (c) => {
  const refused = problemRefusalUnlessOwner(honoRequestFacts(c), WORDING);
  if (refused) return sendProblem(c, refused);
  const next = Number((readJsonBody(c) as { limit: string }).limit);
  return holdForStepUp(c, {
    kind: 'spending.raise',
    target: 'monthly spending limit',
    input: { limitMicro: next },
    reason: `Let agents spend up to ${limitMoney(next)} a month without asking.`,
    commit: async (confirming) => {
      const stale = problemRefusalUnlessOwner(confirming, WORDING);
      if (stale) return { status: stale.status, body: stale };
      store.setLimit(next);
      lines.push(`Raised the monthly limit to ${limitMoney(next)} · confirmed with password`);
      return { status: 200, body: { limitMicro: String(next) } };
    },
  });
});

const registry = composeRegistry([spendingDomain], { logger: noopLogger });
const ports = { prechecks: { 'connector-store': () => undefined } };
const owner = frontDoorStepUpHarness(() => [
  {
    path: '/',
    routes: createCapabilityHttpRoutes({
      registry: () => registry,
      capabilities: spendingDomain.capabilities,
      ports,
    }),
  },
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry, ports) },
  { path: '/api/hand', routes: hand },
]);

let audited: Array<{ action: string; outcome?: string; error?: string; summary?: string }> = [];

beforeEach(() => {
  resetHeldStepUpsForTests();
  store = new SpendingStore(createTestDb());
  lines.length = 0;
  initConnectorSpending({
    store,
    outsider: () => false,
    activity: { emit: async (event) => void lines.push(event.summary) },
    personActor: { actorType: 'user', actorLabel: 'You' },
  });
  audited = [];
  initAuditTrail({
    log: {
      record: (row: (typeof audited)[number]) => (audited.push(row), row),
    } as never as AuditLog,
    accounts: new Proxy({}, { get: () => () => 'made-up-actor' }) as AccountIds,
  });
});

afterAll(() => {
  initConnectorSpending(undefined);
  resetAuditTrail();
});

type Door = 'hand' | 'rest' | 'invoke';
type Ingress = 'direct' | 'own-tunnel' | 'managed' | 'lan';

/** A raise to $40 through one door, as one caller. */
function raise(door: Door, headers: Record<string, string> = {}, ingress: Ingress = 'direct') {
  const url =
    door === 'hand'
      ? '/api/hand/limit'
      : door === 'rest'
        ? '/api/connectors/spending/limit'
        : '/api/capabilities/connectors.set_spending_limit/invoke';
  return owner
    .call(door === 'invoke' ? 'post' : 'put', url, ingress)
    .set(headers)
    .send({ limit: '40000000' });
}

/** An answer without what differs per request or per hold. */
function answer(res: { status: number; body: Record<string, unknown> }) {
  const { instance: _i, heldActionId: _h, expiresAt: _e, requestCode: _r, ...body } = res.body;
  return { status: res.status, body };
}

describe('every caller hears what the hand route told it (Security condition 3)', () => {
  const rows: Array<[string, Record<string, string>, Ingress]> = [
    ['the owner, from the app', {}, 'direct'],
    ['no Origin', { Origin: '' }, 'direct'],
    ['a page on another site', { Origin: 'https://elsewhere.example.invalid' }, 'direct'],
    ['a null Origin', { Origin: 'null' }, 'direct'],
    ['an agent header', { 'x-dorkos-agent': 'not-a-real-token' }, 'direct'],
    ['an approval token', { 'x-dorkos-approval': 'made-up-token' }, 'direct'],
    ['a key beside the cookie', { Authorization: 'Bearer dork_made_up' }, 'direct'],
    ['the owner over their own tunnel', {}, 'own-tunnel'],
    ['the owner over managed remote access', {}, 'managed'],
    ['the owner from the network', {}, 'lan'],
  ];

  it.each(rows)('%s', async (_who, headers, ingress) => {
    const expected = answer(await raise('hand', headers, ingress));
    resetHeldStepUpsForTests();
    const viaRest = answer(await raise('rest', headers, ingress));
    resetHeldStepUpsForTests();
    const viaInvoke = answer(await raise('invoke', headers, ingress));
    if (ingress === 'lan') {
      // The central network list refuses the spending path, as it refused the hand route there
      // (the oracle's own path is not on it); `/invoke` is not on that list, so the mount
      // refuses an `act` call from the network itself.
      expect([viaRest.status, viaRest.body.code, viaRest.body.detail]).toEqual([
        403,
        'not_from_network',
        'Change spending limits at this computer.',
      ]);
      expect([viaInvoke.status, viaInvoke.body.code]).toEqual([403, 'not_from_network']);
    } else {
      expect(viaRest).toEqual(expected);
      expect(viaInvoke).toEqual(expected);
    }
    expect(store.limit()).toBeNull();
  });
});

describe('a raise holds as the hand route held it (Security conditions 8 and 9)', () => {
  /** Ask, then confirm, through one door. */
  async function roundTrip(door: Door) {
    const held = await raise(door);
    expect(held.status).toBe(428);
    const { heldActionId, expiresAt: _expires, ...body } = held.body as Record<string, unknown>;
    const entry = peekHeldStepUp(heldActionId as string)!;
    const {
      heldActionId: _id,
      nonce: _n,
      issuedAt: _i,
      expiresAt: _e,
      ...statement
    } = entry.statement;
    const holdRows = audited.filter((row) => !row.action.startsWith('http.')).length;
    const done = await owner.confirm(heldActionId as string);
    return {
      body,
      statement,
      reason: entry.reason,
      holdRows,
      confirmed: done.status,
      rows: audited
        .filter((row) => !row.action.startsWith('http.'))
        .map(({ action, outcome, error, summary }) => ({ action, outcome, error, summary })),
      lines: [...lines],
      limit: store.limit(),
    };
  }

  it.each(['rest', 'invoke'] as const)('through %s', async (door) => {
    const handTrip = await roundTrip('hand');
    store.setLimit(null);
    lines.length = 0;
    audited = [];
    const mounted = await roundTrip(door);
    expect(mounted.body).toEqual(handTrip.body);
    expect(mounted.statement).toEqual(handTrip.statement);
    expect(mounted.reason).toBe(handTrip.reason);
    expect(mounted.holdRows).toBe(0);
    expect(mounted.rows).toEqual(handTrip.rows);
    expect(mounted.rows.map((row) => row.action)).toEqual(['step-up.confirm']);
    expect(mounted.confirmed).toBe(handTrip.confirmed);
    expect(mounted.lines).toEqual(handTrip.lines);
    expect(mounted.limit).toBe(40_000_000);
  });

  it('in-process is refused, by the caller bar below the mount, and changes nothing', async () => {
    // No pass reaches the registry from here, so the bar refuses before any hold is built.
    const refused = registry.invoke('connectors.set_spending_limit', { limit: '40000000' }, {});
    await expect(refused).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
    await expect(refused).rejects.not.toBeInstanceOf(StepUpRequired);
    expect(store.limit()).toBeNull();
  });
});

describe('the routes’ own answers, through both doors', () => {
  const put = (
    door: 'rest' | 'invoke',
    which: 'limit' | 'price',
    body: unknown,
    toolkit = 'tavily'
  ) =>
    door === 'rest'
      ? owner
          .call(
            'put',
            which === 'limit'
              ? '/api/connectors/spending/limit'
              : `/api/connectors/spending/prices/${toolkit}`
          )
          .send(body as object)
      : owner
          .call('post', `/api/capabilities/connectors.set_spending_${which}/invoke`)
          .send(which === 'limit' ? (body as object) : { toolkit, ...(body as object) });

  it.each(['rest', 'invoke'] as const)('through %s: the 400 sentences', async (door) => {
    const detail = async (res: PromiseLike<{ body: { detail?: string; issues?: unknown } }>) => {
      const { body } = await res;
      expect(body.issues).toBeUndefined();
      return body.detail;
    };
    expect(await detail(put(door, 'limit', { limit: 'forty' }))).toBe('Enter an amount, like 40.');
    expect(await detail(put(door, 'limit', {}))).toBe('Enter an amount, like 40.');
    expect(await detail(put(door, 'limit', { limit: '9999' }))).toBe(
      'Enter at least $0.01, or leave it empty.'
    );
    expect(await detail(put(door, 'limit', { limit: '10000000001' }))).toMatch(
      /^Enter \$.+ or less\.$/
    );
    expect(await detail(put(door, 'price', { price: 'x' }))).toBe('Enter an amount, like 0.30.');
    expect(await detail(put(door, 'price', { price: 'x' }, '-bad'))).toBe('No such app.');
    expect(store.limit()).toBeNull();
  });

  it.each(['rest', 'invoke'] as const)(
    'through %s: a narrowing change applies at once',
    async (door) => {
      store.setLimit(40_000_000);
      const lowered = await put(door, 'limit', { limit: '20000000' });
      expect([lowered.status, lowered.body.limitMicro]).toEqual([200, '20000000']);
      store.setPrice('tavily', 300_000);
      expect((await put(door, 'price', { price: '500000' }, 'TAVILY')).status).toBe(200);
      expect(store.price('tavily')).toBe(500_000);
      expect(lines).toEqual([
        'Lowered the monthly limit to $20.00',
        "Set tavily's price to about $0.50 a run",
      ]);
    }
  );

  it('a first price holds, and its confirm says so in the Activity line', async () => {
    const held = await put('rest', 'price', { price: '300000' });
    expect(held.status).toBe(428);
    expect(peekHeldStepUp(held.body.heldActionId)!.statement.target).toBe(
      'price per run for tavily'
    );
    await owner.confirm(held.body.heldActionId);
    expect(store.price('tavily')).toBe(300_000);
    expect(lines).toEqual(["Set tavily's price to about $0.30 a run · confirmed with password"]);
  });

  it('words a confirmed change against the limit at the moment it is confirmed', async () => {
    store.setLimit(40_000_000);
    const held = await put('rest', 'limit', { limit: '60000000' });
    store.setLimit(80_000_000);
    await owner.confirm(held.body.heldActionId);
    expect(store.limit()).toBe(60_000_000);
    expect(lines).toEqual(['Lowered the monthly limit to $60.00 · confirmed with password']);
  });
});
