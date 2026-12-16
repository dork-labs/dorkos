/**
 * Who is calling, for to-dos (DOR-3088): only the owner's own session cookie proves a person
 * (Security's Must for PR 2), and the calling agent's id comes from one function (DOR-3640).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  login: false,
  ownerId: 'user_owner' as string | null,
  authDb: undefined as unknown,
}));
vi.mock('../../core/config-manager.js', () => ({
  configManager: {
    get: vi.fn((key: string) => (key === 'auth' ? { enabled: state.login } : undefined)),
  },
}));
vi.mock('../../core/auth/index.js', () => ({
  readOwnerAccount: () => (state.ownerId ? { id: state.ownerId } : null),
  hasAnyUser: () => state.ownerId !== null,
  readAuthDb: () => state.authDb,
}));

import { createDb, runMigrations, session, user } from '@dorkos/db';
import type { RequestFacts } from '../../../http/request-facts.js';
import type { RequestUser } from '../../core/auth/session-gate.js';
import { APPROVAL_TOKEN_HEADER } from '../../core/capabilities/index.js';
import { requestFactsFor } from '../../../http/__tests__/described-request.js';
import { personSessionWasMissing } from '../../../lib/person-without-session.js';
import { callerAgentId, heldNetworkOwner, personProof } from '../caller.js';

const OWNER_COOKIE: RequestUser = { userId: 'user_owner', credential: 'cookie' };
const OWNER_KEY: RequestUser = {
  userId: 'user_owner',
  credential: 'api-key',
  credentialId: 'key-1',
};
const GUEST_COOKIE: RequestUser = { userId: 'user_guest', credential: 'cookie' };

/** A request from this computer, which is where the open gate lets anything in with login off. */
function here(described: Parameters<typeof requestFactsFor>[0] = {}) {
  return requestFactsFor({
    ...described,
    headers: { host: 'localhost:4242', ...described.headers },
  });
}

afterEach(() => {
  state.login = false;
  state.ownerId = 'user_owner';
});

describe('personProof', () => {
  it('is not proven by the open gate: login off, no headers, no cookie', async () => {
    expect(personProof(await here())).toBe(false);
  });

  it("is proven by the owner's own session cookie", async () => {
    expect(personProof(await here({ user: OWNER_COOKIE }))).toBe(true);
    state.login = true;
    expect(personProof(await here({ user: OWNER_COOKIE }))).toBe(true);
  });

  it('is not proven by an API key, someone else, an agent, or an approval token', async () => {
    expect(personProof(await here({ user: OWNER_KEY }))).toBe(false);
    expect(personProof(await here({ user: GUEST_COOKIE }))).toBe(false);
    expect(
      personProof(await here({ user: OWNER_COOKIE, headers: { 'x-dorkos-agent': 'token' } }))
    ).toBe(false);
    expect(
      personProof(await here({ user: OWNER_COOKIE, headers: { [APPROVAL_TOKEN_HEADER]: 'tok' } }))
    ).toBe(false);
  });

  it('is never proven by a sign-in that is not the owner, when no owner account exists', async () => {
    state.ownerId = null;
    expect(personProof(await here({ user: OWNER_COOKIE }))).toBe(false);
  });
});

describe('personProof with no owner account (sign-in off)', () => {
  it('is proven by the person at this computer: no sign-in, nothing a program sends', async () => {
    state.ownerId = null;
    expect(personProof(await here())).toBe(true);
    expect(personProof(await here({ headers: { origin: 'http://localhost:4242' } }))).toBe(true);
  });

  it('is never an agent, an approval token, or a program key', async () => {
    state.ownerId = null;
    expect(personProof(await here({ headers: { 'x-dorkos-agent': 'token' } }))).toBe(false);
    expect(personProof(await here({ headers: { [APPROVAL_TOKEN_HEADER]: 'tok' } }))).toBe(false);
    expect(personProof(await here({ headers: { authorization: 'Bearer key' } }))).toBe(false);
    expect(personProof(await here({ headers: { 'x-api-key': 'key' } }))).toBe(false);
  });

  it("is never another site's page", async () => {
    state.ownerId = null;
    expect(personProof(await here({ headers: { origin: 'http://evil.example' } }))).toBe(false);
    expect(personProof(await here({ headers: { 'sec-fetch-site': 'cross-site' } }))).toBe(false);
  });

  it('is never another device on the network', () => {
    state.ownerId = null;
    const fromNetwork: RequestFacts = {
      headers: { host: '192.168.1.20:4243' },
      peerAddress: '192.168.1.31',
      forwardedAddress: undefined,
      connectionEncrypted: false,
      ingress: 'lan',
      user: undefined,
      agentIdentity: undefined,
    };
    expect(personProof(fromNetwork)).toBe(false);
  });

  it('leaves no step-up note on the request it only answers about', async () => {
    const facts = { ...(await here()), method: 'GET' };
    expect(personProof(facts)).toBe(false);
    expect(personSessionWasMissing(facts)).toBe(false);
  });

  it('answers the same for a read as for a change', async () => {
    state.ownerId = null;
    expect(personProof({ ...(await here()), method: 'GET' })).toBe(true);
    state.ownerId = 'user_owner';
    expect(personProof({ ...(await here()), method: 'GET' })).toBe(false);
  });

  it('stops the moment an owner account exists', async () => {
    expect(personProof(await here())).toBe(false);
  });
});

describe('personProof from the network (DOR-5070)', () => {
  const HOST = '192.168.1.20:4243';

  /** The owner's two network sign-ins: the phone was let run agents, the laptop was not. */
  function seedNetworkSignIns(): void {
    const db = createDb(':memory:');
    runMigrations(db);
    const now = new Date();
    db.insert(user)
      .values({ id: 'user_owner', name: 'Owner', email: 'owner@dork.test', updatedAt: now })
      .run();
    for (const id of ['phone', 'laptop']) {
      db.insert(session)
        .values({
          id,
          token: `token-${id}`,
          userId: 'user_owner',
          route: 'lan',
          expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
          updatedAt: now,
          lastActiveAt: now,
          networkAgentTurnsAt: id === 'phone' ? now : null,
        })
        .run();
    }
    state.authDb = db;
  }

  /** The owner's cookie on a network sign-in, sent by the app's own page. */
  function fromNetwork(sessionId: string): RequestFacts {
    return {
      headers: { host: HOST },
      peerAddress: '192.168.1.31',
      forwardedAddress: undefined,
      connectionEncrypted: false,
      ingress: 'lan',
      user: { userId: 'user_owner', credential: 'cookie', sessionId, route: 'lan' },
      agentIdentity: undefined,
    };
  }

  afterEach(() => {
    state.authDb = undefined;
  });

  it('is not proven by a network sign-in the owner never let run agents', () => {
    seedNetworkSignIns();
    expect(personProof(fromNetwork('laptop'))).toBe(false);
  });

  it('is proven by a network sign-in the owner let run agents, as a message from it would be', () => {
    seedNetworkSignIns();
    expect(personProof(fromNetwork('phone'))).toBe(true);
  });

  it("still holds a network request another page sent on the owner's cookie", () => {
    seedNetworkSignIns();
    const facts = fromNetwork('phone');
    expect(
      personProof({ ...facts, headers: { ...facts.headers, origin: 'http://evil.example' } })
    ).toBe(false);
  });

  it("leaves the owner's own cookie at this computer as it was", async () => {
    seedNetworkSignIns();
    expect(personProof(await here({ user: OWNER_COOKIE }))).toBe(true);
  });

  describe('heldNetworkOwner', () => {
    it("is the owner's sign-in on a network device not let run agents", () => {
      seedNetworkSignIns();
      expect(heldNetworkOwner(fromNetwork('laptop'))).toBe(true);
    });

    it('is not a device let run agents (it proves the person instead), or this computer', async () => {
      seedNetworkSignIns();
      expect(heldNetworkOwner(fromNetwork('phone'))).toBe(false);
      expect(heldNetworkOwner(await here({ user: OWNER_COOKIE }))).toBe(false);
    });

    it("is never another page riding the owner's cookie, an agent, or someone else", () => {
      seedNetworkSignIns();
      const laptop = fromNetwork('laptop');
      expect(
        heldNetworkOwner({
          ...laptop,
          headers: { ...laptop.headers, origin: 'http://evil.example' },
        })
      ).toBe(false);
      expect(
        heldNetworkOwner({ ...laptop, headers: { ...laptop.headers, 'x-dorkos-agent': 'token' } })
      ).toBe(false);
      expect(heldNetworkOwner({ ...laptop, user: { ...laptop.user!, userId: 'user_guest' } })).toBe(
        false
      );
    });
  });
});

describe('callerAgentId', () => {
  const lookup = (path: string) => (path === '/agents/ana' ? 'agent-ana' : undefined);

  it('names the agent its verified identity points at', () => {
    expect(callerAgentId({ agentPath: '/agents/ana' }, lookup)).toEqual({
      ok: true,
      agentId: 'agent-ana',
    });
  });

  it('names nobody for no identity, an inactive one, or an agent not on the team', () => {
    expect(callerAgentId(undefined, lookup)).toEqual({ ok: false, code: 'NO_AGENT' });
    expect(callerAgentId({ agentPath: '/agents/ana', inactive: 'revoked' }, lookup)).toEqual({
      ok: false,
      code: 'NO_AGENT',
    });
    expect(callerAgentId({ agentPath: '/agents/zed' }, lookup)).toEqual({
      ok: false,
      code: 'UNKNOWN_AGENT',
    });
  });
});
