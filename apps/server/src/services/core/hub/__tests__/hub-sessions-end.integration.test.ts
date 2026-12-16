/**
 * A hub signing everyone out (`hub-sessions-end.ts`), through real Better
 * Auth, the real gate check, the real computer store and link codes: after
 * it, every kind of credential the hub held is refused, one test each; and a
 * failure at any step leaves the counter unapplied and nothing ended.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apikey,
  auditEvents,
  createDb,
  hubSessionsEnd,
  runMigrations,
  session,
  type Db,
} from '@dorkos/db';

import { env } from '../../../../env.js';

/** This server's role, read by `currentServerRole`; set per test, put back after. */
const startingRole = env.DORKOS_SERVER_ROLE;
const role = {
  set value(next: typeof env.DORKOS_SERVER_ROLE) {
    env.DORKOS_SERVER_ROLE = next;
  },
};
afterAll(() => {
  env.DORKOS_SERVER_ROLE = startingRole;
});
role.value = 'hub';

const { initAuth, verifyRequestAuth } = await import('../../auth/index.js');
const config = await import('../../config-manager.js');
const { seedLegacyMcpApiKey } = await import('../../auth/seed-legacy-mcp-key.js');
const live = await import('../../auth/sessions/live-connections.js');
const runner = await import('../hub-assignment-runner.js');
const serving = await import('../hub-serving.js');
const { hubSignIn } = await import('./hub-sign-in-flow.js');
const { startFakePublicIssuer } = await import('./fake-public-issuer.js');
const { HUB_SIGN_IN_CALLBACK_PATH } = await import('../hub-sign-in.js');
const sessionsEnd = await import('../hub-sessions-end.js');
const { liveHubSessionsEndSteps, liveHubSessionsEndDeps } =
  await import('../../../../startup/hub/hub-sessions-end.js');
const sync = await import('../hub-assignment-sync.js');
const inFlight = await import('../hub-in-flight.js');
const signingKey = await import('../hub-signing-key.js');
const store = await import('../../hub-relay/computer-store.js');
const { authorizeComputerDial } = await import('../../hub-relay/relay-endpoint.js');
const { LinkCodeBook } = await import('../../hub-relay/link-codes.js');

const ADDRESS = 'https://hub-1.example.invalid';
const OWNER = 'acct_owner';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/129.0.0.0';
const PHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';

let issuer: Awaited<ReturnType<typeof startFakePublicIssuer>>;
let root: string;
let home: string;
let db: Db;
let auth: ReturnType<typeof initAuth>;
let ownerId: string;
let codes: InstanceType<typeof LinkCodeBook>;

/** The live steps, over this test's computer store and link codes. */
function steps(
  overrides: Partial<import('../hub-sessions-end.js').HubSessionsEndSteps> = {}
): import('../hub-sessions-end.js').HubSessionsEndSteps {
  return {
    ...liveHubSessionsEndSteps(home),
    closeComputer: () => {},
    voidLinkCodes: () => codes.voidAll(),
    ...overrides,
  };
}

const REQUEST = { epoch: 1, exposureSince: null, assignmentId: 'asg_2' };

/** Sign everyone out with the live steps. */
const apply = (request: import('../hub-sessions-end.js').HubSessionsEndRequest = REQUEST) =>
  sessionsEnd.applyHubSessionsEnd(db, request, steps());

/** Whom the gate lets in with these headers, as a request through the front door. */
const gate = (headers: Record<string, string>) =>
  verifyRequestAuth({ headers, peerAddress: '203.0.113.7', ingress: 'direct' });

/** A signed-in browser on the hub, from `userAgent`. */
async function signedIn(userAgent: string): Promise<string> {
  const { cookie } = await hubSignIn(auth, ADDRESS, { userAgent });
  expect(cookie).toMatch(/session_token=/);
  return cookie;
}

/** Link a computer to this hub; its relay secret. */
async function link(computerId: string): Promise<string> {
  const secret = randomBytes(32).toString('base64url');
  await store.storeLinkedComputer(
    {
      computerId,
      secretHash: store.relaySecretHash(secret),
      computerKey: randomBytes(32).toString('base64url'),
      role: 'computer',
      linkedVia: 'https',
    },
    home
  );
  return secret;
}

/** How the hub's relay endpoint answers a dial with `secret`. */
function dial(secret: string) {
  const decision = authorizeComputerDial(
    { authorization: `Bearer ${secret}` },
    {
      isHub: () => true,
      servingOrigin: () => ADDRESS,
      findComputer: (s) => store.findComputerBySecret(s, home),
      sign: () => (() => Buffer.alloc(64)) as never,
      accept: () => {},
    }
  );
  return decision.ok ? 'open' : decision.status;
}

beforeAll(async () => {
  vi.stubEnv('BETTER_AUTH_SECRET', undefined);
  issuer = await startFakePublicIssuer();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-hub-sessions-end-'));
  config.initConfigManager(root);
  db = createDb(path.join(root, 'auth.db'));
  runMigrations(db);
  auth = initAuth(db, root);
  await runner.createHubOwner(auth, { email: 'owner@hub-1.example.invalid', name: 'Owner' });
  await runner.linkHubOwner(auth, OWNER);
  ownerId = db
    .select()
    .from((await import('@dorkos/db')).user)
    .get()!.id;
});

afterAll(async () => {
  await issuer.close();
  fs.rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

beforeEach(() => {
  role.value = 'hub';
  serving.resetHubServingStateForTests();
  serving.setHubServingState({
    state: 'serving',
    assignment: {
      state: 'assigned',
      assignmentId: 'asg_1',
      assignedAt: '2026-11-03T09:00:00Z',
      ownerAccountId: OWNER,
      issuer: issuer.issuer,
      address: ADDRESS,
      frontDoorProof: { header: 'x-example-proof', secret: 's'.repeat(40) },
      signIn: { clientId: issuer.clientId, redirectUri: `${ADDRESS}${HUB_SIGN_IN_CALLBACK_PATH}` },
    },
  } as never);
  db.delete(session).run();
  db.delete(apikey).run();
  db.delete(hubSessionsEnd).run();
  live.resetLiveConnectionsForTests();
  // Trust the cookie cache as a process up for a while would: the sign-out
  // itself must make the gate stop trusting it.
  live.endRestartWindowForTests();
  home = fs.mkdtempSync(path.join(root, 'home-'));
  codes = new LinkCodeBook();
});

describe('after a hub signs everyone out, an old credential is refused', () => {
  it('a browser sign-in, even with its cached cookie snapshot', async () => {
    const cookie = await signedIn(MAC);
    expect(await gate({ cookie })).toMatchObject({ credential: 'cookie' });
    await apply();
    expect(await gate({ cookie })).toBeNull();
    // Gone from the store, not only from this process's memory.
    expect(db.select().from(session).all()).toEqual([]);
  });

  it('a phone sign-in', async () => {
    const cookie = await signedIn(PHONE);
    expect(await gate({ cookie })).toMatchObject({ credential: 'cookie' });
    await apply();
    expect(await gate({ cookie })).toBeNull();
  });

  it('an API key', async () => {
    const { key } = await auth.api.createApiKey({ body: { userId: ownerId, name: 'Script' } });
    expect(await gate({ authorization: `Bearer ${key}` })).not.toBeNull();
    await apply();
    expect(await gate({ authorization: `Bearer ${key}` })).toBeNull();
  });

  it('the seeded legacy MCP key, which the programs list never revokes', async () => {
    const legacy = `dork_mcp_${randomBytes(24).toString('hex')}`;
    // Read through the module: the manager is made in `beforeAll`.
    config.configManager.set('mcp', { ...config.configManager.get('mcp'), apiKey: legacy });
    await seedLegacyMcpApiKey(db);
    expect(await gate({ authorization: `Bearer ${legacy}` })).not.toBeNull();
    await apply();
    expect(await gate({ authorization: `Bearer ${legacy}` })).toBeNull();
  });

  it('a computer`s relay secret: one linked before the exposure must re-key, a later one is forgotten', async () => {
    const before = await link('mac-before');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const since = new Date().toISOString();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const after = await link('mac-after');
    expect([dial(before), dial(after)]).toEqual(['open', 'open']);

    const { counts } = await apply({ ...REQUEST, exposureSince: since });

    expect(dial(before)).toBe(409);
    expect(dial(after)).toBe(401);
    expect(store.readLinkedComputers(home).map((c) => c.computerId)).toEqual(['mac-before']);
    expect(counts).toMatchObject({ computersToRekey: 1, computersDropped: 1 });
  });

  it('every computer is forgotten when the service gives no exposure time', async () => {
    const secret = await link('mac-1');
    await apply();
    expect(dial(secret)).toBe(401);
    expect(store.readLinkedComputers(home)).toEqual([]);
  });

  it('an outstanding link code', async () => {
    const { code } = codes.mint({ kind: 'chats' });
    await apply();
    expect(codes.consume(code)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('a link code spent just before, whose link was still being written', async () => {
    const { code } = codes.mint({ kind: 'chats' });
    const redeemed = codes.consume(code);
    if (!redeemed.ok) throw new Error('the code should redeem');
    await apply();
    await expect(
      store.storeLinkedComputer(
        {
          computerId: 'mac-late',
          secretHash: store.relaySecretHash(randomBytes(32).toString('base64url')),
          computerKey: randomBytes(32).toString('base64url'),
          role: 'computer',
          linkedVia: 'https',
        },
        home,
        redeemed.stillGood
      )
    ).rejects.toThrow(store.LinkCodeVoidedError);
    expect(store.readLinkedComputers(home)).toEqual([]);
  });

  it('the key from before per-user keys, if still in the settings file', async () => {
    config.configManager.set('mcp', {
      ...config.configManager.get('mcp'),
      apiKey: `dork_mcp_${randomBytes(24).toString('hex')}`,
    });
    await apply();
    expect(config.configManager.get('mcp')?.apiKey ?? null).toBeNull();
  });
});

describe('what a sign-out records', () => {
  it('stores the counter with the deletion and writes one audit row of counts only', async () => {
    await signedIn(MAC);
    const { key } = await auth.api.createApiKey({ body: { userId: ownerId, name: 'Script' } });
    const auditBefore = db.select().from(auditEvents).all().length;

    await apply();

    expect(sessionsEnd.readAppliedHubSessionsEnd(db)).toEqual({
      epoch: 1,
      exposureSince: null,
      secretsListed: [],
    });
    // However many sign-ins ended, a cached snapshot of any is not trusted for a while.
    expect(live.inRestartWindow()).toBe(true);
    const rows = db.select().from(auditEvents).all().slice(auditBefore);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: 'dorkos-cloud',
      actorKind: 'external',
      action: 'hub.sessions_end.applied',
      reason: 'assignment asg_2',
    });
    expect(rows[0]!.summary).toContain('1 sign-ins, 1 API keys');
    expect(JSON.stringify(rows[0])).not.toContain(key);
  });
});

describe('a failure at any step', () => {
  const boom = () => {
    throw new Error('made to fail');
  };
  it.each([
    ['listSecrets', { listSecrets: async () => boom() }],
    ['clearKeptCredentials', { clearKeptCredentials: boom }],
    ['endRelaySecrets', { endRelaySecrets: async () => boom() }],
    ['closeComputer', { closeComputer: boom }],
    ['voidLinkCodes', { voidLinkCodes: boom }],
    ['endSignIns', { endSignIns: boom }],
    ['revokeApiKeys', { revokeApiKeys: boom }],
    ['recordAudit', { recordAudit: boom }],
    ['storeEpoch', { storeEpoch: boom }],
  ] as const)(
    '%s leaves the counter unapplied and every sign-in and key in place',
    async (_, failing) => {
      const cookie = await signedIn(MAC);
      await auth.api.createApiKey({ body: { userId: ownerId, name: 'Script' } });
      // A linked computer, so the step that closes its connection runs.
      await link('mac-1');

      await expect(
        sessionsEnd.applyHubSessionsEnd(db, REQUEST, steps(failing as never))
      ).rejects.toThrow('made to fail');

      expect(sessionsEnd.readAppliedHubSessionsEnd(db).epoch).toBe(0);
      expect(db.select().from(session).all()).toHaveLength(1);
      expect(db.select().from(apikey).all()).toHaveLength(1);
      expect(await gate({ cookie })).not.toBeNull();
    }
  );
});

describe('a request still in flight when the counter rises', () => {
  // The assignment as Cloud sends it names an https issuer.
  const HTTPS_ISSUER = 'https://accounts.example.invalid';

  it('is waited for, and the sign-in and key it made are ended too', async () => {
    signingKey.resetHubSigningKeyForTests();
    signingKey.ensureHubSigningKey(home, true);
    sync.writeHubOwnerPin(home, {
      ownerAccountId: OWNER,
      issuer: HTTPS_ISSUER,
      pinnedAt: '2026-11-03T09:00:00.000Z',
    });
    const deps = runner.liveHubDeps(
      home,
      {
        readAssignment: async () => ({
          state: 'assigned',
          assignmentId: 'asg_2',
          assignedAt: '2026-11-03T09:00:00Z',
          ownerAccountId: OWNER,
          issuer: HTTPS_ISSUER,
          address: ADDRESS,
          frontDoorProof: { header: 'x-example-proof', secret: 't'.repeat(40) },
          sessionsEndEpoch: 1,
        }),
        confirm: async () => {},
      },
      liveHubSessionsEndDeps(home)
    );

    const finished = inFlight.noteHubRequest();
    const syncing = sync.syncHubAssignment(deps);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sessionsEnd.readAppliedHubSessionsEnd(db).epoch).toBe(0);
    // The held request finishes what it was doing: a sign-in and a key.
    const context = await auth.$context;
    await context.internalAdapter.createSession(ownerId, false);
    const { key } = await auth.api.createApiKey({ body: { userId: ownerId, name: 'Late' } });
    finished();

    expect(await syncing).toMatchObject({ kind: 'serving' });
    expect(db.select().from(session).all()).toEqual([]);
    expect(await gate({ authorization: `Bearer ${key}` })).toBeNull();
    signingKey.resetHubSigningKeyForTests();
  });
});
