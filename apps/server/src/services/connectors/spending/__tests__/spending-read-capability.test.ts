/**
 * `GET /api/connectors/spending` on the capability mount (DOR-4978): the money
 * settings are the owner's, so the read sits behind the account-decision bar
 * (Security t2d R13). This is a deliberate tightening, pinned here: the hand
 * route answered every caller that passed the session gate with the summary,
 * an agent, an API key, a page on another site and another signed-in account
 * among them. The owner still reads it, from this computer and from the network.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { apikey, createDb, runMigrations } from '@dorkos/db';
import { defaultKeyHasher } from '@better-auth/api-key';

import { connectorStoreUnavailable } from '../../../../routes/connector-owner-boundary.js';
import { capabilityGroup } from '../../../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import type { AccountDecisionPolicy } from '../../../../lib/http/account-decision-bar.js';
import type { RequestUser } from '../../../core/auth/session-gate.js';
import { markIngress } from '../../../core/remote/ingress-mark.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { initAuth } from '../../../core/auth/index.js';
import { spendingReadDomain } from '../spending-read-capability.js';
import { initConnectorSpending } from '../spending-port.js';
import { SpendingStore } from '../spending-store.js';

const target = swappableServer();
const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
const OWN_ORIGIN = 'http://localhost:4242';
let home: string;
let user: RequestUser | undefined;
let network = false;
let migration: 'ok' | 'migration_failed' = 'ok';

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-spending-read-'));
  initConfigManager(home);
  // A live key of the owner's, `Bearer machine`: the gate verifies it, so the bar is what answers.
  const db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  const signUp = await initAuth(db, home).api.signUpEmail({
    body: { email: 'owner' + '@' + 'northwind.test', password: 'a-long-password-1', name: 'Owner' },
    asResponse: true,
  });
  const ownerId = ((await signUp.json()) as { user: { id: string } }).user.id;
  const now = new Date();
  db.insert(apikey)
    .values({
      id: 'key-machine',
      referenceId: ownerId,
      name: 'machine',
      key: await defaultKeyHasher('machine'),
      enabled: true,
      createdAt: now,
      updatedAt: now,
    })
    .run();
});
afterAll(() => {
  initConnectorSpending(undefined);
  fs.rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  const store = new SpendingStore(createTestDb());
  store.setLimit(40_000_000);
  initConnectorSpending({ store, outsider: () => false });
  user = undefined;
  network = false;
  migration = 'ok';
});

/** The mount behind one account-decision policy, as boot hands it the bar and the precheck. */
function app(policy: Partial<AccountDecisionPolicy> = {}) {
  const ports = {
    accountDecision: {
      resolveOwner: () => OWNER,
      loginEnabled: () => false,
      trustedOrigins: () => [OWN_ORIGIN],
      ...policy,
    },
    prechecks: {
      'connector-store': () =>
        connectorStoreUnavailable({ migrationHealth: () => ({ status: migration }) } as never),
    },
  };
  return target.mount(
    honoGroupListener(capabilityGroup(spendingReadDomain, {}, ports), {
      before: async (c, next) => {
        if (user) c.set('user', user);
        if (network) markIngress(c.env.incoming, 'wifi');
        await next();
      },
    })
  );
}

const read = (server = app()) => request(server).get('/api/connectors/spending');

describe('the spend limit read', () => {
  it('answers the owner the summary, from this computer and from the network', async () => {
    const res = await read().set('Origin', OWN_ORIGIN).expect(200);
    expect(res.body).toMatchObject({ limitMicro: '40000000', meterReadable: true });
    // A device on the network reaches DorkOS only through its own signed-in session.
    network = true;
    user = { userId: 'owner', credential: 'cookie', sessionId: 'owner-phone' };
    const fromNetwork = await read().set('Origin', OWN_ORIGIN);
    expect([fromNetwork.status, fromNetwork.body]).toEqual([200, res.body]);
  });

  // Each of these got the summary from the hand route; each is refused now, on purpose.
  it.each([
    ['an agent', { 'x-dorkos-agent': 'not-a-real-token' }, 'person_only'],
    ['a program key', { Authorization: 'Bearer machine' }, 'person_only'],
    ['an approval retry', { 'x-dorkos-approval': 'made-up-token' }, 'person_only'],
    [
      'a page on another site',
      { Origin: 'https://elsewhere.example.invalid' },
      'origin_not_allowed',
    ],
  ])('refuses %s, which the hand route let read it', async (_who, headers, code) => {
    const res = await read().set(headers);
    expect([res.status, res.body.code]).toEqual([403, code]);
    expect(res.body.limitMicro).toBeUndefined();
  });

  it('with login on, refuses another signed-in account and an API key alone', async () => {
    const server = app({
      loginEnabled: () => true,
      isAccountOwner: (who) => who?.userId === 'owner',
    });
    user = { userId: 'teammate', credential: 'cookie' };
    expect((await read(server)).body.code).toBe('owner_only');
    user = { userId: 'owner', credential: 'api-key', credentialId: 'key-1' };
    expect((await read(server)).body.code).toBe('person_only');
    user = { userId: 'owner', credential: 'cookie', sessionId: 'owner-browser' };
    expect((await read(server)).status).toBe(200);
  });

  it('answers the connector store’s 503 first, as the group’s gate did', async () => {
    migration = 'migration_failed';
    const res = await read().set('x-dorkos-agent', 'not-a-real-token');
    expect(res.status).toBe(503);
  });
});
