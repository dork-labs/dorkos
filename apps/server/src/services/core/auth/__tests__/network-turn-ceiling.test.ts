/**
 * Which network requests hold the turns they start (DOR-3242): every one, except
 * the owner's own verified sign-in from the app's own page. An API key, no
 * sign-in, a teammate, an agent, a sign-in made on another route, or a request
 * another page sent is still held to the runtime's default, as DOR-3037 made it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const owner = vi.hoisted(() => ({ id: 'owner-1' as string | null }));
const store = vi.hoisted(() => ({ db: undefined as Db | undefined }));

vi.mock('../index.js', () => ({
  readOwnerAccount: () => (owner.id ? { id: owner.id } : null),
  readAuthDb: () => store.db,
}));

import { createDb, runMigrations, session, user, type Db } from '@dorkos/db';

/** Network sign-ins on the owner's account; `allowed` are the ones let run agents. */
function seedSessions(allowed: readonly string[]): void {
  const db = createDb(':memory:');
  runMigrations(db);
  const now = new Date();
  db.insert(user)
    .values({ id: 'owner-1', name: 'Owner', email: 'owner@dork.test', updatedAt: now })
    .run();
  for (const id of ['phone', 'laptop']) {
    db.insert(session)
      .values({
        id,
        token: `token-${id}`,
        userId: 'owner-1',
        route: 'lan',
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        updatedAt: now,
        lastActiveAt: now,
        networkAgentTurnsAt: allowed.includes(id) ? now : null,
      })
      .run();
  }
  store.db = db;
}

import type { RequestFacts } from '../../../../http/request-facts.js';
import type { RequestUser } from '../session-gate.js';
import {
  NETWORK_TURN_CEILING,
  networkTurnBound,
  networkTurnCeiling,
  networkTurnHeld,
} from '../sessions/network-turn-ceiling.js';

const HOST = '192.168.1.20:4243';
const OWNER_ON_NETWORK: RequestUser = {
  userId: 'owner-1',
  credential: 'cookie',
  sessionId: 'phone',
  route: 'lan',
};

/** A request's facts: from the network unless `ingress` says otherwise. */
function facts(
  user: RequestUser | undefined,
  headers: Record<string, string> = {},
  ingress: RequestFacts['ingress'] = 'lan'
): RequestFacts {
  return {
    headers: { host: ingress === 'lan' ? HOST : 'localhost:4242', ...headers },
    peerAddress: ingress === 'lan' ? '192.168.1.31' : '127.0.0.1',
    forwardedAddress: undefined,
    connectionEncrypted: false,
    ingress,
    user,
    agentIdentity: undefined,
  };
}

beforeEach(() => {
  owner.id = 'owner-1';
  seedSessions(['phone']);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('a network device runs agents only once the owner allowed it at the computer', () => {
  const fromAppPage = facts(OWNER_ON_NETWORK, {
    origin: `http://${HOST}`,
    'sec-fetch-site': 'same-origin',
  });

  it('holds the owner sign-in from the app page while the device is not allowed', () => {
    seedSessions([]);
    expect(networkTurnHeld(fromAppPage)).toBe(true);
    expect(networkTurnCeiling(fromAppPage)).toEqual({ permissionCeiling: NETWORK_TURN_CEILING });
  });

  it('holds it with no page headers at all while the device is not allowed', () => {
    seedSessions([]);
    expect(networkTurnHeld(facts(OWNER_ON_NETWORK))).toBe(true);
  });

  it('allowing one device does not allow another', () => {
    seedSessions(['laptop']);
    expect(networkTurnHeld(fromAppPage)).toBe(true);
  });

  it('an allowed device that sits idle for 12 hours is held again', () => {
    seedSessions(['phone']);
    const idleSince = new Date(Date.now() - 12 * 60 * 60 * 1000 - 1000);
    store.db!.update(session).set({ lastActiveAt: idleSince, createdAt: idleSince }).run();
    expect(networkTurnHeld(fromAppPage)).toBe(true);
  });

  it('turning it off takes effect on the next turn', () => {
    seedSessions(['phone']);
    expect(networkTurnHeld(fromAppPage)).toBe(false);
    store.db!.update(session).set({ networkAgentTurnsAt: null }).run();
    expect(networkTurnHeld(fromAppPage)).toBe(true);
  });

  it('holds a cookie whose session id is missing', () => {
    const { sessionId: _sessionId, ...noSession } = OWNER_ON_NETWORK;
    expect(networkTurnHeld(facts(noSession as RequestUser))).toBe(true);
  });
});

describe('the owner signed in on the network, on an allowed device, is not held', () => {
  it('runs a turn from the app page as at the desk', () => {
    const own = facts(OWNER_ON_NETWORK, {
      origin: `http://${HOST}`,
      'sec-fetch-site': 'same-origin',
    });
    expect(networkTurnHeld(own)).toBe(false);
    expect(networkTurnBound(own)).toBeUndefined();
    expect(networkTurnCeiling(own)).toEqual({});
  });

  it('is not held when the request names no page at all', () => {
    expect(networkTurnHeld(facts(OWNER_ON_NETWORK))).toBe(false);
  });
});

describe('everything else on the network is still held', () => {
  const held: [string, RequestFacts][] = [
    ['no sign-in', facts(undefined)],
    ['an API key', facts({ userId: 'owner-1', credential: 'api-key', credentialId: 'k1' })],
    ['a teammate signed in on the network', facts({ ...OWNER_ON_NETWORK, userId: 'teammate-1' })],
    ['a sign-in with no route', facts({ userId: 'owner-1', credential: 'cookie', sessionId: 's' })],
    ['a sign-in made on another route', facts({ ...OWNER_ON_NETWORK, route: 'network' })],
    ['an agent header beside the cookie', facts(OWNER_ON_NETWORK, { 'x-dorkos-agent': 'tok' })],
    ['an empty agent header', facts(OWNER_ON_NETWORK, { 'x-dorkos-agent': '' })],
    ['another site', facts(OWNER_ON_NETWORK, { 'sec-fetch-site': 'cross-site' })],
    ['a sibling site', facts(OWNER_ON_NETWORK, { 'sec-fetch-site': 'same-site' })],
    ['a foreign page', facts(OWNER_ON_NETWORK, { origin: 'http://192.168.1.99:8080' })],
    ['an https page on this host', facts(OWNER_ON_NETWORK, { origin: `https://${HOST}` })],
    ['an opaque origin', facts(OWNER_ON_NETWORK, { origin: 'null' })],
  ];

  it.each(held)('%s', (_, request) => {
    expect(networkTurnHeld(request)).toBe(true);
    expect(networkTurnBound(request)).toBe(NETWORK_TURN_CEILING);
    expect(networkTurnCeiling(request)).toEqual({ permissionCeiling: NETWORK_TURN_CEILING });
  });

  it('holds the owner when no owner is registered', () => {
    owner.id = null;
    expect(networkTurnHeld(facts(OWNER_ON_NETWORK))).toBe(true);
  });

  it('never holds a request that did not come over the network', () => {
    expect(networkTurnHeld(facts(undefined, {}, 'direct'))).toBe(false);
    expect(
      networkTurnHeld(facts({ ...OWNER_ON_NETWORK, userId: 'teammate-1' }, {}, 'direct'))
    ).toBe(false);
  });
});
