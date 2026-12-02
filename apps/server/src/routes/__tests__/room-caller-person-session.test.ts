/**
 * `resolveCaller` once an owner exists (DOR-3330): only the owner's browser
 * session writes in a room as them. A caller with no agent header and no
 * session, or with only a key, still reads as the owner, but a write is
 * refused, 401 `PERSON_SESSION_REQUIRED`, so no program here can post, change
 * members or stop a turn as the person.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ owner: { id: 'user_owner' } as { id: string } | null }));
const registry = vi.hoisted(() => ({
  resolveAgent: vi.fn(() => ({ id: 'agent-author', kind: 'agent' })),
  bindOwner: vi.fn(() => ({ id: 'owner-author', kind: 'human' })),
  human: vi.fn(() => ({ id: 'someone', kind: 'human' })),
}));

vi.mock('../../services/core/auth/index.js', () => ({ readOwnerAccount: () => state.owner }));
vi.mock('../../services/rooms/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/rooms/index.js')>()),
  getRoomService: () => ({ authorRegistry: registry }),
  resolveOperatorAuthor: () => ({ id: 'owner-author', kind: 'human' }),
}));

import type { RequestFacts } from '../../http/request-facts.js';
import { resolveCaller } from '../room-caller.js';
import '../../__tests__/wire-member-directory.js';

/** A caller with no agent header, and the given account. */
function facts(
  user?: RequestFacts['user']
): Pick<RequestFacts, 'headers' | 'agentIdentity' | 'user'> {
  return { headers: {}, agentIdentity: undefined, user };
}

beforeEach(() => {
  state.owner = { id: 'user_owner' };
});

describe('resolveCaller with an owner', () => {
  it('lets a caller with no session read as the owner', () => {
    expect(resolveCaller(facts(), 'read', 'room-route').id).toBe('owner-author');
  });

  it('refuses a write with no session: it could be any program here', () => {
    expect(() => resolveCaller(facts(), 'write', 'room-route')).toThrow(
      expect.objectContaining({ code: 'PERSON_SESSION_REQUIRED' })
    );
  });

  it('never lets a key write as the owner, though it reads as them', () => {
    const key = {
      userId: 'user_owner',
      credential: 'api-key' as const,
      credentialId: 'key-1',
    };
    expect(resolveCaller(facts(key), 'read', 'room-route').id).toBe('owner-author');
    expect(() => resolveCaller(facts(key), 'write', 'room-route')).toThrow(
      expect.objectContaining({ code: 'PERSON_SESSION_REQUIRED' })
    );
  });

  it('lets the owner’s browser session write as the owner', () => {
    const session = { userId: 'user_owner', credential: 'cookie' as const };
    expect(resolveCaller(facts(session), 'write', 'room-route').id).toBe('owner-author');
  });
});

describe('resolveCaller with nobody owning this install yet', () => {
  it('lets the person at this computer write, as before', () => {
    state.owner = null;
    expect(resolveCaller(facts(), 'write', 'room-route').id).toBe('owner-author');
  });
});

/** What `resolveCaller` answers: the author it acts as, or the refusal it throws. */
function answer(
  f: Pick<RequestFacts, 'headers' | 'agentIdentity' | 'user'>,
  access: 'read' | 'write'
) {
  try {
    return resolveCaller(f, access, 'room-route').id;
  } catch (err) {
    const { code, message } = err as { code: string; message: string };
    return `${code}: ${message}`;
  }
}

const LIVE = {
  agentPath: '/agents/example',
  displayName: 'Example',
  createdAt: '2026-01-01T00:00:00Z',
};
const UNVERIFIED =
  'AGENT_IDENTITY_UNVERIFIED: That agent identity could not be verified. Its token may have been revoked, or it may have expired.';
const KEY_WRITE = 'PERSON_SESSION_REQUIRED: Post as yourself from the DorkOS app.';
const NO_SESSION_WRITE = 'PERSON_SESSION_REQUIRED: Confirm it’s you with your password to do this.';
const COOKIE = (userId: string) => ({ userId, credential: 'cookie' as const });
const KEY = (userId: string) => ({ userId, credential: 'api-key' as const, credentialId: 'key-1' });

describe('V7: every route cell of member-checks §6.3, before and after G4', () => {
  // Purpose: fails if moving the ladder into the member directory changed any answer on the
  // route door, author or refusal code and words, in any posture.
  it.each<
    [string, Pick<RequestFacts, 'headers' | 'agentIdentity' | 'user'>, boolean, string, string]
  >([
    [
      'a verified agent',
      { headers: {}, agentIdentity: LIVE, user: undefined },
      true,
      'agent-author',
      'agent-author',
    ],
    [
      'a verified agent, no owner yet',
      { headers: {}, agentIdentity: LIVE, user: undefined },
      false,
      'agent-author',
      'agent-author',
    ],
    [
      'an agent token that cannot be verified',
      { headers: { 'x-dorkos-agent': 'bad' }, agentIdentity: undefined, user: undefined },
      true,
      UNVERIFIED,
      UNVERIFIED,
    ],
    [
      'an inactive (revoked) agent',
      {
        headers: { 'x-dorkos-agent': 'old' },
        agentIdentity: { ...LIVE, inactive: 'revoked' },
        user: undefined,
      },
      false,
      UNVERIFIED,
      UNVERIFIED,
    ],
    [
      'the owner’s browser session',
      facts(COOKIE('user_owner')),
      true,
      'owner-author',
      'owner-author',
    ],
    ['the owner’s key', facts(KEY('user_owner')), true, 'owner-author', KEY_WRITE],
    ['another account’s session', facts(COOKIE('user_other')), true, 'someone', 'someone'],
    [
      'no agent token and no session, an owner exists',
      facts(),
      true,
      'owner-author',
      NO_SESSION_WRITE,
    ],
    ['no agent token and no session, no owner yet', facts(), false, 'owner-author', 'owner-author'],
  ])('%s', (_name, f, ownerExists, read, write) => {
    state.owner = ownerExists ? { id: 'user_owner' } : null;
    expect([answer(f, 'read'), answer(f, 'write')]).toEqual([read, write]);
    // The same call twice answers the same: the ladder reads, and keeps nothing.
    expect([answer(f, 'read'), answer(f, 'write')]).toEqual([read, write]);
  });
});

describe('the room route door and the legacy MCP key or an approval retry (DOR-5597)', () => {
  const CANNOT = expect.objectContaining({ code: 'UNIDENTIFIED_CALLER' });
  const legacy = {
    userId: 'user_owner',
    credential: 'api-key' as const,
    credentialId: 'key-legacy',
    legacyMcpKey: true as const,
  };
  const withRetry = (user?: RequestFacts['user']) => ({
    ...facts(user),
    headers: { 'x-dorkos-approval': 'approval-example' },
  });

  it('refuses the seeded legacy key a room read, though it is on the owner’s account', () => {
    expect(() => resolveCaller(facts(legacy), 'read', 'room-route')).toThrow(CANNOT);
    // A route that borrows the ladder without the room door's name reads it as before.
    expect(resolveCaller(facts(legacy), 'read', 'search').id).toBe('owner-author');
  });

  it('refuses a room read that carries an approval token, with or without a session', () => {
    expect(() => resolveCaller(withRetry(), 'read', 'room-route')).toThrow(CANNOT);
    const session = { userId: 'user_owner', credential: 'cookie' as const };
    expect(() => resolveCaller(withRetry(session), 'read', 'room-route')).toThrow(CANNOT);
    // A route off the list keeps its own check for the token and reads as before.
    expect(resolveCaller(withRetry(), 'read', 'search').id).toBe('owner-author');
  });

  // Security S1 on #4980: the change cells, not only the reads.
  it('refuses a change by either one, the owner’s session beside it or no owner yet', () => {
    expect(() => resolveCaller(facts(legacy), 'write', 'room-route')).toThrow(CANNOT);
    const session = { userId: 'user_owner', credential: 'cookie' as const };
    expect(() => resolveCaller(withRetry(session), 'write', 'room-route')).toThrow(CANNOT);
    state.owner = null;
    expect(() => resolveCaller(withRetry(), 'write', 'room-route')).toThrow(CANNOT);
  });

  it('still reads an agent turn that carries the header as that agent', () => {
    const agent = { agentPath: '/agents/example', displayName: 'Example' };
    const caller = {
      ...withRetry(),
      headers: { 'x-dorkos-approval': 'approval-example', 'x-dorkos-agent': 'token-example' },
      agentIdentity: agent as RequestFacts['agentIdentity'],
    };
    expect(resolveCaller(caller, 'read', 'room-route').id).toBe('agent-author');
  });
});
