/**
 * The private space's member directory (spec `member-checks` §6.3): today's
 * caller resolution for the rooms, in one function. `resolveCaller` (the
 * route door) and `callerAuthor` (the capability door) both ask its
 * `resolveMember` through the port (`member-directory.ts`) and map the answer
 * back to an author and today's words; `memberOf` answers the member gate from
 * the same ladder. Startup makes it over the auth store's two owner reads and
 * puts it in the port's slot (`startup/member-directory.ts`), so this module
 * imports no auth code and is cheap to load. When the private space
 * becomes a tenant on the space store (item 16), only this implementation
 * changes.
 *
 * It only reads. Nothing here writes, notes or keeps anything: the same call
 * twice gives the same answer.
 *
 * The rule it carries is decided (ADR `261015-125850`): while login is off,
 * this computer is trusted, so a call from this computer with no session acts
 * as its owner.
 *
 * @module services/core/member-checks/private-space-directory
 */
import type { Member } from '@dorkos/shared/permissions';
import {
  APPROVAL_RETRY_REFUSED_AT,
  LEGACY_KEY_REFUSED_AT,
  type MemberCaller,
  type MemberDirectory,
  type NotAMember,
  type RefusalReason,
  type Resolution,
} from './member-directory.js';

/** The refusal code each reason carries, as today. */
const CODE_OF: Readonly<Record<Exclude<RefusalReason, 'directory-unwired'>, string>> = {
  'agent-unverified': 'AGENT_IDENTITY_UNVERIFIED',
  'chat-without-agent': 'UNIDENTIFIED_CALLER',
  'named-nobody': 'UNIDENTIFIED_CALLER',
  'key-writes': 'PERSON_SESSION_REQUIRED',
  'no-session-write': 'PERSON_SESSION_REQUIRED',
  'legacy-key': 'UNIDENTIFIED_CALLER',
  'approval-retry': 'UNIDENTIFIED_CALLER',
};

/**
 * What the directory decides by, handed in by startup: the two owner reads
 * (`readOwnerAccount` and `ownerAccountExists`) and whether login is on (the
 * `auth.enabled` setting), or by a test that hands its own.
 */
export interface PrivateSpaceReads {
  /** The owner's account id, or `null` while no owner account exists. */
  ownerAccountId(): string | null;
  /** Whether an owner account exists; `true` when the store cannot be read (`ownerAccountExists`). */
  ownerExists(): boolean;
  /** Whether login is on. A read that throws counts as on, so the directory fails closed. */
  loginOn(): boolean;
}

/** The person at Owner: the only person member a private space has. */
const OWNER: Member = { kind: 'person', level: 'owner' };

function refused(reason: Exclude<RefusalReason, 'directory-unwired'>): Resolution {
  return { notAMember: true, refusal: CODE_OF[reason], reason };
}

/** A signed-in account: the owner's is the Owner member; any other is not a member, with no refusal. */
function accountAnswer(userId: string, owner: string | null, member: Member): Resolution {
  return userId === owner
    ? { member, actsAs: { owner } }
    : { notAMember: true, actsAs: { human: userId } };
}

/** Whether login is on; a read that throws reads as on, so a caller naming nobody is refused. */
function loginIsOn(reads: PrivateSpaceReads): boolean {
  try {
    return reads.loginOn();
  } catch {
    return true;
  }
}

/**
 * Make a private-space directory over the given reads.
 *
 * @param reads - Where it reads who owns this computer.
 */
export function createPrivateSpaceDirectory(reads: PrivateSpaceReads): MemberDirectory {
  const resolveMember = (caller: MemberCaller, access: 'read' | 'write'): Resolution => {
    // A verified agent acts as itself, first: an agent under the owner's session still
    // posts as itself. Its member is decided by the verified identity, never by its id.
    if (caller.agent) {
      const { agentId, roomsHandle } = caller.agent;
      return {
        member: { kind: 'agent', level: 'owner', ownerLevel: 'owner', agentId },
        actsAs: { agent: roomsHandle },
      };
    }
    // A token that did not verify (unknown, revoked or expired) answers nobody.
    if (caller.agentTokenPresented) return refused('agent-unverified');
    // A chat is its agent or nobody; never the person (capability door).
    if (caller.door === 'capability' && caller.chatSessionId !== undefined) {
      return refused('chat-without-agent');
    }
    // Before any account or operator rung, so neither can answer for them (DOR-5597).
    const named = caller.named;
    if (caller.approvalTokenPresented && named && APPROVAL_RETRY_REFUSED_AT.has(named)) {
      return refused('approval-retry');
    }
    if (caller.account?.legacyMcpKey && named && LEGACY_KEY_REFUSED_AT.has(named)) {
      return refused('legacy-key');
    }
    const owner = reads.ownerAccountId();
    const { account } = caller;
    if (caller.door === 'capability') {
      // The capability door cannot tell a key from a session: a plain person.
      if (account) return accountAnswer(account.userId, owner, OWNER);
      return loginIsOn(reads)
        ? refused('named-nobody')
        : { member: OWNER, actsAs: { operator: true } };
    }
    // The route door: a key reads as its account but never writes as it.
    if (account && !account.browserSession && access === 'write') return refused('key-writes');
    if (account) {
      const program =
        account.browserSession || account.keyId === undefined ? undefined : account.keyId;
      const member: Member =
        program === undefined
          ? OWNER
          : { kind: 'person', level: 'owner', program: { keyId: program, ceiling: 'owner' } };
      return accountAnswer(account.userId, owner, member);
    }
    // No session: reads are free; a change needs the owner's session once an owner exists.
    if (access === 'write' && owner !== null) return refused('no-session-write');
    return { member: OWNER, actsAs: { operator: true } };
  };

  return {
    resolveMember,
    memberOf(caller, _space, access): Member | NotAMember {
      const answer = resolveMember(caller, access);
      if ('member' in answer) return answer.member;
      return 'refusal' in answer
        ? { notAMember: true, refusal: answer.refusal }
        : { notAMember: true };
    },
    ownerAccountOf() {
      const accountId = reads.ownerAccountId();
      return accountId === null ? null : { accountId };
    },
    hasOwnerAccount() {
      return reads.ownerExists();
    },
    loginOn() {
      return loginIsOn(reads);
    },
  };
}
