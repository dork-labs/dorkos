/**
 * The private space's member directory (spec `member-checks` §6.3, V7, V22): every
 * cell of the table answers the member, or "not a member" with today's refusal code;
 * a verified agent is its member whatever its id lookup says; a non-owner account is
 * not a member with no refusal; and the directory only reads. The rooms' author and
 * words for each cell are held by the parity rows in `routes/__tests__/room-caller-person-session.test.ts`
 * and `services/rooms/__tests__/member-rooms.test.ts`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { mayMember, type Member } from '@dorkos/shared/permissions';
import { agentCaller, ROOM_REFUSALS } from '../../../rooms/service/room-caller-author.js';
import type { AuthorRegistry } from '../../../rooms/author-registry.js';
import { requireMemberDirectory } from '../../../../startup/member-directory.js';
import '../../../../__tests__/wire-member-directory.js';
import { readOwnerAccount } from '../../auth/index.js';
import { ownerAccountExists } from '../../auth/gate-policy.js';
import {
  createPrivateSpaceDirectory,
  memberDirectory,
  memberDirectoryWired,
  type MemberDirectory,
  type MemberCaller,
  type RefusalReason,
  type Resolution,
} from '../index.js';
import { setMemberDirectory } from '../member-directory.js';

const OWNER_ID = 'account-owner';

/** Startup's own directory, put in the slot by the import every room fixture makes. */
let wired: MemberDirectory;
beforeAll(() => {
  wired = memberDirectory();
});
const PRIVATE = { private: true } as const;
const HANDLE = { agentPath: '/agents/example', displayName: 'Example' };

/** A directory over a fixed posture (who owns it, and whether login is on), counting its reads. */
function directory(owner: string | null, login: boolean | 'throws' = false) {
  const reads = { count: 0 };
  const dir = createPrivateSpaceDirectory({
    ownerAccountId: () => (reads.count++, owner),
    ownerExists: () => (reads.count++, owner !== null),
    loginOn: () => {
      reads.count++;
      if (login === 'throws') throw new Error('the config cannot be read');
      return login;
    },
  });
  return { dir, reads };
}

const OWNER: Member = { kind: 'person', level: 'owner' };
const agentMember = (agentId: string | null): Member => ({
  kind: 'agent',
  level: 'owner',
  ownerLevel: 'owner',
  agentId,
});
const refusal = (reason: RefusalReason, refusalCode: string): Resolution => ({
  notAMember: true,
  refusal: refusalCode,
  reason,
});

// Each caller names its door: a door off the rule lists unless a row names a room door.
const route = (rest: Partial<MemberCaller> = {}): MemberCaller => ({
  door: 'route',
  named: 'member-gate-route',
  agentTokenPresented: false,
  ...rest,
});
const capability = (rest: Partial<MemberCaller> = {}): MemberCaller => ({
  door: 'capability',
  named: 'capability',
  agentTokenPresented: false,
  ...rest,
});

const agent = (agentId: string | null) => ({ agent: { agentId, roomsHandle: HANDLE } });
const cookie = (userId: string) => ({ account: { userId, browserSession: true } });
const key = (userId: string) => ({ account: { userId, browserSession: false, keyId: 'key-1' } });

/** Whether login is on in a row's posture; off when a row says nothing. */
type Login = boolean | 'throws';

describe('resolveMember, every cell of §6.3 (V7)', () => {
  type Row = [string, MemberCaller, 'read' | 'write', string | null, Resolution, Login?];
  const UNVERIFIED = refusal('agent-unverified', 'AGENT_IDENTITY_UNVERIFIED');
  const ROUTE_KEY = { ...OWNER, program: { keyId: 'key-1', ceiling: 'owner' as const } };
  it.each<Row>([
    // A verified agent: its member at its owner's level, on both doors, in every posture.
    [
      'verified agent, route',
      route(agent('agent-1')),
      'write',
      OWNER_ID,
      { member: agentMember('agent-1'), actsAs: { agent: HANDLE } },
    ],
    [
      'verified agent, capability, login on',
      capability({ ...agent('agent-1') }),
      'write',
      OWNER_ID,
      { member: agentMember('agent-1'), actsAs: { agent: HANDLE } },
      true,
    ],
    [
      'verified agent, id unresolved, route',
      route(agent(null)),
      'write',
      null,
      { member: agentMember(null), actsAs: { agent: HANDLE } },
    ],
    [
      'verified agent, id unresolved, capability',
      capability(agent(null)),
      'write',
      OWNER_ID,
      { member: agentMember(null), actsAs: { agent: HANDLE } },
    ],
    // A token that cannot be verified (unknown, revoked or expired: an inactive identity).
    [
      'unverified or inactive token, route',
      route({ agentTokenPresented: true }),
      'read',
      OWNER_ID,
      UNVERIFIED,
    ],
    [
      'unverified or inactive token, capability',
      capability({ agentTokenPresented: true }),
      'read',
      null,
      UNVERIFIED,
    ],
    [
      'a chat with no agent, capability',
      capability({ chatSessionId: 'session-1' }),
      'read',
      OWNER_ID,
      refusal('chat-without-agent', 'UNIDENTIFIED_CALLER'),
    ],
    // The owner's session; the owner's key (a program at Owner) reads, never writes.
    [
      'owner session, route write',
      route(cookie(OWNER_ID)),
      'write',
      OWNER_ID,
      { member: OWNER, actsAs: { owner: OWNER_ID } },
    ],
    [
      'owner key, route read',
      route(key(OWNER_ID)),
      'read',
      OWNER_ID,
      { member: ROUTE_KEY, actsAs: { owner: OWNER_ID } },
    ],
    [
      'owner key, route write',
      route(key(OWNER_ID)),
      'write',
      OWNER_ID,
      refusal('key-writes', 'PERSON_SESSION_REQUIRED'),
    ],
    [
      'owner account, capability (key or session alike)',
      capability({ ...key(OWNER_ID) }),
      'write',
      OWNER_ID,
      { member: OWNER, actsAs: { owner: OWNER_ID } },
      true,
    ],
    // A second account: not a member, no refusal; it acts as its own author.
    [
      'second account, route',
      route(cookie('account-second')),
      'write',
      OWNER_ID,
      { notAMember: true, actsAs: { human: 'account-second' } },
    ],
    [
      'second account, capability',
      capability({ account: { userId: 'account-second', browserSession: false } }),
      'read',
      OWNER_ID,
      { notAMember: true, actsAs: { human: 'account-second' } },
      true,
    ],
    // No agent token and no session.
    [
      'nobody, route read, owner exists',
      route(),
      'read',
      OWNER_ID,
      { member: OWNER, actsAs: { operator: true } },
    ],
    [
      'nobody, route write, owner exists',
      route(),
      'write',
      OWNER_ID,
      refusal('no-session-write', 'PERSON_SESSION_REQUIRED'),
    ],
    [
      'nobody, route write, no owner yet',
      route(),
      'write',
      null,
      { member: OWNER, actsAs: { operator: true } },
    ],
    [
      'nobody, capability, login off',
      capability(),
      'write',
      OWNER_ID,
      { member: OWNER, actsAs: { operator: true } },
    ],
    [
      'nobody, capability, login on',
      capability(),
      'read',
      OWNER_ID,
      refusal('named-nobody', 'UNIDENTIFIED_CALLER'),
      true,
    ],
    [
      'nobody, capability, login unreadable (fails closed)',
      capability(),
      'read',
      null,
      refusal('named-nobody', 'UNIDENTIFIED_CALLER'),
      'throws',
    ],
  ])('%s', (_name, caller, access, owner, expected, login = false) => {
    // Purpose: fails if any cell's member or refusal differs from today's resolution.
    const { dir, reads } = directory(owner, login);
    expect(dir.resolveMember(caller, access)).toEqual(expected);
    // The directory only reads: the same call again gives the same answer.
    const before = reads.count;
    expect(dir.resolveMember(caller, access)).toEqual(expected);
    expect(reads.count - before).toBe(before);
  });
});

describe('memberOf, ownerAccountOf and hasOwnerAccount', () => {
  it('memberOf answers the member, or not a member with only the refusal code', () => {
    // Purpose: fails if the port leaked the rooms' handle or reason, or lost the refusal.
    const { dir } = directory(OWNER_ID);
    expect(dir.memberOf(route(), PRIVATE, 'read')).toEqual(OWNER);
    expect(dir.memberOf(route(), PRIVATE, 'write')).toEqual({
      notAMember: true,
      refusal: 'PERSON_SESSION_REQUIRED',
    });
    expect(dir.memberOf(route(cookie('account-second')), PRIVATE, 'read')).toEqual({
      notAMember: true,
    });
  });

  it('a second account is not a member and passes the gate in a private space', () => {
    // Purpose: fails if a non-owner account were refused by the member gate on a Mac.
    const { dir } = directory(OWNER_ID);
    expect(dir.memberOf(capability(cookie('account-second')), PRIVATE, 'read')).toEqual({
      notAMember: true,
    });
    const action = { capabilityId: 'example.read', tier: 'observe' as const, area: null };
    expect(mayMember('not-a-member', action, PRIVATE)).toEqual({ allowed: true, level: 'outside' });
  });

  it('reads who owns this computer, on each call', () => {
    // Purpose: fails if the owner were cached, so a new owner was missed.
    expect(directory(OWNER_ID).dir.ownerAccountOf(PRIVATE)).toEqual({ accountId: OWNER_ID });
    expect(directory(null).dir.ownerAccountOf(PRIVATE)).toBeNull();
    expect(directory(OWNER_ID).dir.hasOwnerAccount(PRIVATE)).toBe(true);
    expect(directory(null).dir.hasOwnerAccount(PRIVATE)).toBe(false);
    // Whether login is on, for memberMay's receipts rule: read per call, on when unreadable.
    expect(directory(OWNER_ID, true).dir.loginOn(PRIVATE)).toBe(true);
    expect(directory(OWNER_ID, false).dir.loginOn(PRIVATE)).toBe(false);
    expect(directory(OWNER_ID, 'throws').dir.loginOn(PRIVATE)).toBe(true);
  });
});

describe('V22: a key ceiling below Owner', () => {
  it('holds the program at Member; on a Mac the ceiling is Owner and nothing changes', () => {
    // Purpose: fails if a key's ceiling stopped bounding its program, or a Mac's key were
    // given a ceiling below its owner's.
    const { dir } = directory(OWNER_ID);
    const answer = dir.resolveMember(route(key(OWNER_ID)), 'read');
    if (!('member' in answer) || answer.member.kind !== 'person')
      throw new Error('expected a person');
    expect(answer.member.program?.ceiling).toBe('owner');
    const action = { capabilityId: 'example.read', tier: 'observe' as const, area: null };
    expect(mayMember(answer.member, action, PRIVATE)).toEqual({ allowed: true, level: 'owner' });
    const held = { ...answer.member, program: { keyId: 'key-1', ceiling: 'member' as const } };
    expect(mayMember(held, action, PRIVATE)).toEqual({
      allowed: false,
      reason: 'level-refuses',
      level: 'member',
      boundedBy: 'key',
    });
  });
});

describe('the rooms say what the directory refuses', () => {
  it('every refusal reason carries the same code in the rooms as in the directory', () => {
    // Purpose: fails if the rooms threw a different code than the member gate records.
    const { dir } = directory(OWNER_ID, true);
    const callers: [RefusalReason, MemberCaller, 'read' | 'write'][] = [
      ['agent-unverified', route({ agentTokenPresented: true }), 'read'],
      ['chat-without-agent', capability({ chatSessionId: 'session-1' }), 'read'],
      ['named-nobody', capability(), 'read'],
      ['key-writes', route(key(OWNER_ID)), 'write'],
      ['no-session-write', route(), 'write'],
      [
        'legacy-key',
        route({ named: 'room-route', account: { ...key(OWNER_ID).account, legacyMcpKey: true } }),
        'read',
      ],
      ['approval-retry', route({ named: 'room-route', approvalTokenPresented: true }), 'read'],
    ];
    const listed = [...callers.map(([reason]) => reason), 'directory-unwired'].sort();
    expect(listed).toEqual(Object.keys(ROOM_REFUSALS).sort());
    for (const [reason, caller, access] of callers) {
      const answer = dir.resolveMember(caller, access);
      expect(answer).toMatchObject({ reason, refusal: ROOM_REFUSALS[reason].code });
    }
    setMemberDirectory(undefined);
    try {
      const unwired = memberDirectory().resolveMember(route(), 'read');
      expect(unwired).toMatchObject({ refusal: ROOM_REFUSALS['directory-unwired'].code });
    } finally {
      setMemberDirectory(wired);
    }
  });
});

describe('the slot', () => {
  it("V7: the slot holds startup's directory, over exactly the auth store's two owner reads", () => {
    // Purpose: fails if the wiring every room fixture imports left the slot empty or put a
    // directory there over reads other than startup's two.
    expect(memberDirectoryWired()).toBe(true);
    const ownerId = readOwnerAccount()?.id ?? null;
    expect(wired.ownerAccountOf(PRIVATE)).toEqual(ownerId === null ? null : { accountId: ownerId });
    expect(wired.hasOwnerAccount(PRIVATE)).toBe(ownerAccountExists());
  });

  it('an empty slot fails closed: not a member, refused, an owner said to exist and login on', () => {
    // Purpose: fails if a server that never wired the directory let any caller in.
    setMemberDirectory(undefined);
    try {
      const empty = memberDirectory();
      expect(empty.resolveMember(route(), 'read')).toEqual({
        notAMember: true,
        refusal: 'UNIDENTIFIED_CALLER',
        reason: 'directory-unwired',
      });
      expect(empty.memberOf(capability(), PRIVATE, 'read')).toEqual({
        notAMember: true,
        refusal: 'UNIDENTIFIED_CALLER',
      });
      expect([
        empty.ownerAccountOf(PRIVATE),
        empty.hasOwnerAccount(PRIVATE),
        empty.loginOn(PRIVATE),
      ]).toEqual([null, true, true]);
    } finally {
      setMemberDirectory(wired);
    }
  });

  it('boot stops before the rooms when the slot is empty', () => {
    // Purpose: fails if a server could boot with no directory and refuse every room call.
    setMemberDirectory(undefined);
    try {
      expect(() => requireMemberDirectory()).toThrow(/member directory is not wired/u);
    } finally {
      setMemberDirectory(wired);
    }
    expect(() => requireMemberDirectory()).not.toThrow();
  });
});

describe('the agent id comes with the caller, from its author row', () => {
  const registryWith = (mintedForManifestId: string | null) =>
    ({
      resolveAgent: () => ({ id: 'agent-author', mintedForManifestId }),
    }) as unknown as AuthorRegistry;

  it('V7: a live identity whose author row has no manifest id is still the agent member, id null', () => {
    // Purpose: fails if a missing id could turn a verified agent away or into someone else.
    const { dir } = directory(OWNER_ID);
    for (const minted of ['manifest-1', null]) {
      const { author, agent: caller } = agentCaller(registryWith(minted), HANDLE);
      expect(author.id).toBe('agent-author');
      const answer = dir.resolveMember(route({ agent: caller }), 'write');
      expect(answer).toEqual({ member: agentMember(minted), actsAs: { agent: HANDLE } });
    }
  });
});

describe('the legacy MCP key and an approval retry (DOR-5597)', () => {
  const LEGACY = refusal('legacy-key', 'UNIDENTIFIED_CALLER');
  const RETRY = refusal('approval-retry', 'UNIDENTIFIED_CALLER');
  const legacy = (userId: string) => ({
    account: { ...key(userId).account, legacyMcpKey: true as const },
  });
  const ROUTE_KEY = { ...OWNER, program: { keyId: 'key-1', ceiling: 'owner' as const } };
  type Row = [string, MemberCaller, Resolution, Login?];

  it.each<Row>([
    // The seeded legacy key is not the owner at the room doors, in either posture.
    ['legacy key, room route', route({ named: 'room-route', ...legacy(OWNER_ID) }), LEGACY],
    [
      'legacy key, room capability, login on',
      capability({ named: 'room-capability', ...legacy(OWNER_ID) }),
      LEGACY,
      true,
    ],
    // Off the closed list (DOR-5614 widens it), the same key reads as its account, as before.
    [
      'legacy key, a door off the list (route)',
      route(legacy(OWNER_ID)),
      { member: ROUTE_KEY, actsAs: { owner: OWNER_ID } },
    ],
    [
      'legacy key, a door off the list (capability)',
      capability(legacy(OWNER_ID)),
      { member: OWNER, actsAs: { owner: OWNER_ID } },
      true,
    ],
    // A real API key on the owner's account keeps its answer at the room door.
    [
      'owner API key, room route',
      route({ named: 'room-route', ...key(OWNER_ID) }),
      { member: ROUTE_KEY, actsAs: { owner: OWNER_ID } },
    ],
    // An approval token is never the operator, nor the session beside it.
    [
      'approval token, no session',
      route({ named: 'room-route', approvalTokenPresented: true }),
      RETRY,
    ],
    [
      'approval token with the owner session',
      route({ named: 'room-route', approvalTokenPresented: true, ...cookie(OWNER_ID) }),
      RETRY,
      true,
    ],
    // Off the closed list, a door keeps its own check for the token and answers as before.
    [
      'approval token, a door off the list',
      route({ named: 'search', approvalTokenPresented: true }),
      { member: OWNER, actsAs: { operator: true } },
    ],
    // The agent rungs come first: an agent turn carrying the header is still that agent.
    [
      'approval token on a verified agent',
      route({ named: 'room-route', approvalTokenPresented: true, ...agent('agent-1') }),
      { member: agentMember('agent-1'), actsAs: { agent: HANDLE } },
    ],
  ])('%s', (_name, caller, expected, login = false) => {
    const { dir } = directory(OWNER_ID, login);
    expect(dir.resolveMember(caller, 'read')).toEqual(expected);
  });

  it('refuses both with words that name no credential', () => {
    for (const reason of ['legacy-key', 'approval-retry'] as const) {
      expect(ROOM_REFUSALS[reason].code).toBe('UNIDENTIFIED_CALLER');
      expect(ROOM_REFUSALS[reason].words).not.toMatch(/legacy|approval|token/iu);
    }
  });
});
