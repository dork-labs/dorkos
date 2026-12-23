/**
 * The spend limit's caller rows Security's condition 3 names that need a second account, a key
 * with no cookie, the hub, an encrypted connection or a container port (DOR-4978). Each row is
 * asked of the REST path, of `/invoke` and of the hand route as `routes/connector-spending.ts` ran
 * it (the owner bar, then `holdForStepUp`), rebuilt here as the oracle; status, code and detail
 * must match on all three, and the refusals are pinned as literals too.
 *
 * Real auth over a test database, no chain in front: an owner is a row in it, and a member is
 * a made-up second account.
 */
import type { IncomingMessage } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import { user as userTable } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { readJsonBody, sendProblem } from '@dorkos/http-kit';

import type { ApiEnv } from '../../../../http/api-chain.js';
import { honoRequestFacts } from '../../../../http/request-facts.js';
import { env } from '../../../../env.js';
import type { RequestUser } from '../../../core/auth/session-gate.js';
import { initAuth } from '../../../core/auth/index.js';
import { resetHeldStepUpsForTests } from '../../../core/auth/step-up/step-up-holds.js';
import { configManager, initConfigManager } from '../../../core/config-manager.js';
import { composeRegistry } from '../../../core/capabilities/index.js';
import { markIngress, type IngressKind } from '../../../core/remote/ingress-mark.js';
import { createCapabilityHttpRoutes } from '../../../../routes/capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../../../../routes/capabilities-invoke.js';
import { problemRefusalUnlessOwner } from '../../../../routes/cloud-owner-bar.js';
import { holdForStepUp } from '../../../../routes/step-up-guard.js';
import { spendingDomain } from '../spending-read-capability.js';
import { initConnectorSpending } from '../spending-port.js';
import { SpendingStore } from '../spending-store.js';
import { limitMoney } from '../spend-copy.js';

const OWNER_ID = 'user-owner';
const PERSON_ONLY = 'Only a person can change spending, in the DorkOS app.';
const OWNER_ONLY = 'Only the owner of this DorkOS can change spending.';
const WORDING = { personOnly: PERSON_ONLY, action: 'change spending' };

const registry = composeRegistry([spendingDomain], { logger: noopLogger });
const ports = { prechecks: { 'connector-store': () => undefined } };

let home: string;
let db: ReturnType<typeof createTestDb>;
let user: RequestUser | undefined;
let store: SpendingStore;

/** Make an owner exist, or not: a row in the auth database. */
function ownerExists(exists: boolean): void {
  db.delete(userTable).run();
  if (!exists) return;
  const now = new Date();
  db.insert(userTable)
    .values({
      id: OWNER_ID,
      name: 'Owner',
      email: 'owner@made-up.test',
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-spending-callers-')));
  initConfigManager(home);
  db = createTestDb();
  initAuth(db, home);
});
afterAll(() => {
  initConnectorSpending(undefined);
  fs.rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  resetHeldStepUpsForTests();
  store = new SpendingStore(createTestDb());
  initConnectorSpending({ store, outsider: () => false });
  configManager.set('auth', { enabled: false });
  ownerExists(false);
  user = undefined;
});

/** The mount, `/invoke` and the hand route's raise, with no chain in front: the bars answer. */
function app(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.use(async (c, next) => {
    if (user) c.set('user', user);
    c.set('body', await c.req.json().catch(() => undefined));
    await next();
  });
  router.route(
    '/',
    createCapabilityHttpRoutes({
      registry: () => registry,
      capabilities: spendingDomain.capabilities,
      ports,
    })
  );
  router.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry, ports));
  router.put('/api/hand/limit', (c) => {
    const refused = problemRefusalUnlessOwner(honoRequestFacts(c), WORDING);
    if (refused) return sendProblem(c, refused);
    const next = Number((readJsonBody(c) as { limit: string }).limit);
    return holdForStepUp(c, {
      kind: 'spending.raise',
      target: 'monthly spending limit',
      input: { limitMicro: next },
      reason: `Let agents spend up to ${limitMoney(next)} a month without asking.`,
      commit: async () => ({ status: 200, body: {} }),
    });
  });
  return router;
}

/** How a request reaches the server: its headers, its TCP peer, TLS and the listener it came through. */
interface Caller {
  readonly headers?: Record<string, string>;
  readonly peer?: string;
  readonly encrypted?: true;
  readonly ingress?: IngressKind;
}

/** One raise to $40, as the app's listener hands it over. */
async function send(method: 'PUT' | 'POST', url: string, caller: Caller) {
  const lower = Object.fromEntries(
    Object.entries(caller.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  const incoming = {
    headers: { host: 'localhost', 'content-type': 'application/json', ...lower },
    socket: { remoteAddress: caller.peer ?? '127.0.0.1', encrypted: caller.encrypted ?? false },
    method,
  };
  if (caller.ingress) markIngress(incoming as unknown as IncomingMessage, caller.ingress);
  resetHeldStepUpsForTests();
  const res = await app().request(
    url,
    {
      method,
      headers: { 'content-type': 'application/json', ...(caller.headers ?? {}) },
      body: JSON.stringify({ limit: '40000000' }),
    },
    { incoming }
  );
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: res.status, code: parsed.code, detail: parsed.detail ?? parsed.error };
}

/** The REST path's answer, `/invoke`'s and the hand route's. */
async function threeDoors(caller: Caller) {
  return [
    await send('PUT', '/api/connectors/spending/limit', caller),
    await send('POST', '/api/capabilities/connectors.set_spending_limit/invoke', caller),
    await send('PUT', '/api/hand/limit', caller),
  ];
}

const OWNER: RequestUser = { userId: OWNER_ID, credential: 'cookie', sessionId: 'owner-browser' };
const MEMBER: RequestUser = { userId: 'user-member', credential: 'cookie', sessionId: 'member' };
const KEY: RequestUser = { userId: OWNER_ID, credential: 'api-key', credentialId: 'key-1' };
const HELD = { status: 428, code: 'step_up_required', detail: 'Confirm it’s you to do this.' };

/** `[caller, login on, owner exists, user, caller, expected]`. */
type Row = readonly [
  string,
  boolean,
  boolean,
  RequestUser | undefined,
  Caller,
  { status: number; code: unknown; detail: unknown },
];

const ROWS: readonly Row[] = [
  [
    'a non-owner’s cookie',
    true,
    true,
    MEMBER,
    {},
    { status: 403, code: 'owner_only', detail: OWNER_ONLY },
  ],
  [
    'a key with no cookie, login on',
    true,
    true,
    KEY,
    { headers: { Authorization: 'Bearer made-up' } },
    { status: 403, code: 'person_only', detail: PERSON_ONLY },
  ],
  // With login off and no owner, a program on this computer passes the owner bar (DOR-505), and
  // with no owner there is no password to ask for: the hold stands with no browser to bind.
  [
    'a key with no cookie, login off',
    false,
    false,
    undefined,
    { headers: { Authorization: 'Bearer made-up' } },
    HELD,
  ],
  // The owner bar has no place check, as on the hand route: TLS from the network holds.
  [
    'the owner on an encrypted connection',
    true,
    true,
    OWNER,
    { peer: '192.168.1.20', encrypted: true },
    HELD,
  ],
  ['a container port with the owner’s cookie', true, true, OWNER, { peer: '172.17.0.1' }, HELD],
];

describe('the rows that need more than one account, the same on all three doors', () => {
  it.each(ROWS)('%s', async (_who, login, owner, who, caller, expected) => {
    configManager.set('auth', { enabled: login });
    ownerExists(owner);
    user = who;
    expect(await threeDoors(caller)).toEqual([expected, expected, expected]);
    expect(store.limit()).toBeNull();
  });
});

describe('on a hub', () => {
  const HUB: readonly (readonly [string, RequestUser | undefined, Caller])[] = [
    ['the owner’s cookie', OWNER, {}],
    ['an agent', OWNER, { headers: { 'X-DorkOS-Agent': 'x' } }],
    ['the owner’s key', KEY, { headers: { Authorization: 'Bearer made-up' } }],
  ];

  it.each(HUB)('%s: the hand route’s answer on both doors', async (_who, who, caller) => {
    const mutable = env as { DORKOS_SERVER_ROLE?: string };
    const before = mutable.DORKOS_SERVER_ROLE;
    mutable.DORKOS_SERVER_ROLE = 'hub';
    try {
      configManager.set('auth', { enabled: true });
      ownerExists(true);
      user = who;
      const [rest, invoke, hand] = await threeDoors(caller);
      expect(rest).toEqual(hand);
      expect(invoke).toEqual(hand);
      expect(store.limit()).toBeNull();
    } finally {
      mutable.DORKOS_SERVER_ROLE = before;
    }
  });
});
