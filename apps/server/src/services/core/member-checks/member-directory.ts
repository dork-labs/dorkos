/**
 * Who the member gate asks (spec `member-checks` §6.1): the port, the caller
 * it is given (§6.2), its answers, and its one slot. Space side.
 *
 * A port in the import boundary's sense (`eslint-rules/import-boundary.js`,
 * `PORTS`): every domain that needs to know who a caller is as a member (the
 * rooms today; the member gate in G5; the moved sites in G7 to G11) asks this
 * file, and it imports no domain, only types from `packages/shared`. Startup
 * puts the private-space directory in the slot (`startup/member-directory.ts`);
 * item 16 puts the space store's there instead, and no caller changes.
 *
 * The directory is synchronous, as every owner check it replaces is, and holds
 * no cache: each answer reads the store behind it, so a revoked key or a
 * removed agent holds on the next call. It only reads.
 *
 * @module services/core/member-checks/member-directory
 */
import type { Member, SpaceInCall } from '@dorkos/shared/permissions';

/**
 * The caller, as the server worked it out: never an id from input. Built by
 * the code that asks (the rooms' two caller functions today, the member gate
 * in G5) from server-set facts only.
 */
export interface MemberCaller {
  /**
   * Which door the call came through: `'route'` for a hand route, a read or a
   * change; `'capability'` for a capability's path (HTTP, the outside MCP
   * server, the in-session server, A2A). The two doors have different rungs
   * today (§6.3), and one ladder keeps both.
   */
  readonly door: 'route' | 'capability';
  /**
   * A live, verified agent identity. An inactive (revoked or expired) one is
   * not set here: it is a token that cannot be verified.
   */
  readonly agent?: {
    /**
     * The agent's id, or `null` when it could not be found for this verified
     * identity. Never decides membership.
     */
    readonly agentId: string | null;
    /** The handle the rooms' author registry is keyed by today. Read only into `actsAs`. */
    readonly roomsHandle: { readonly agentPath: string; readonly displayName: string };
  };
  /** Whether the request presented an agent token at all, verified or not. */
  readonly agentTokenPresented: boolean;
  /** The calling chat's session id, on the capability door, when a chat called. */
  readonly chatSessionId?: string;
  /** The signed-in account the session gate proved, when it proved one. Made only by {@link memberAccount}. */
  readonly account?: MemberAccount;
  /**
   * Which door asked, by name, with no default: a rule that holds only at some doors reads
   * it ({@link LEGACY_KEY_REFUSED_AT}), so a caller built without one cannot get an old
   * answer by saying nothing.
   */
  readonly named: NamedDoor;
  /**
   * The request carried an approval token (`X-DorkOS-Approval`), read by the door from the raw
   * header. A retry's token is never a person: it may stand for one approved call, never for
   * the operator. No room route takes a retry today, so the directory refuses any call that
   * presents one. The day a room route runs on the capability mount, where a hash-bound retry
   * is real, this still means presented: the directory refuses a token that was presented and
   * not accepted by the dispatcher as the exact approved request, and only the dispatcher may
   * say accepted, as a fact of its own. Never drop this fact to let a retry through.
   */
  readonly approvalTokenPresented?: true;
}

/**
 * Every door that asks the directory, by name: the member gate's two (`capability`,
 * `member-gate-route`), the rooms' own, and each route that borrows the room routes' ladder
 * (`routes/room-caller.ts`). Each maker of a caller names its door, so a new caller has to
 * pick a name and cannot get an old answer by saying nothing.
 */
export type NamedDoor =
  | 'room-route'
  | 'room-capability'
  | 'capability'
  | 'member-gate-route'
  | 'room-author'
  | 'search'
  | 'space-connections'
  | 'read-cursors'
  | 'session-canvas'
  | 'session-continue'
  | 'feedback'
  | 'extension-rooms'
  | 'extension-forward'
  | 'doc-channel'
  | 'profile';

/**
 * Where the seeded legacy MCP key is refused: it is not the owner (Security, DOR-5594 row 6).
 * Closed. DOR-5614 widens it to every door, with an upgrade path for outside MCP clients that
 * still use the key; until then every other door reads it as its account, as before.
 */
export const LEGACY_KEY_REFUSED_AT: ReadonlySet<NamedDoor> = new Set([
  'room-route',
  'room-capability',
]);

/**
 * Where a call that carries an approval token is refused: a retry's token is never the
 * operator (Security, DOR-5594 row 7). Closed. The doors that borrow the room ladder keep their
 * own checks for it (`clearsTheAgentBar` and the like), as before.
 */
export const APPROVAL_RETRY_REFUSED_AT: ReadonlySet<NamedDoor> = new Set(['room-route']);

/** The signed-in account part of a {@link MemberCaller}. */
export interface MemberAccount {
  readonly userId: string;
  /** Whether the proof was the person's browser session, not a key. Route door only. */
  readonly browserSession: boolean;
  /** The key's id, when the proof was a per-user key. Route door only. */
  readonly keyId?: string;
  /** The proof was the seeded legacy MCP key, as the session gate marked it. */
  readonly legacyMcpKey?: true;
}

/**
 * The session gate's answer, as a door holds it: the request's `user` on a route, or the
 * account facts a capability context carries ({@link sessionAccountFacts}).
 */
export interface SessionAnswer {
  readonly userId?: string;
  readonly credential?: string;
  readonly credentialId?: string;
  readonly legacyMcpKey?: true;
}

/**
 * The one maker of a caller's account part, for every door, so no door can drop a fact the
 * session gate proved. The route door can tell a browser session from a key; the capability
 * door cannot, and reads every account as a plain person's.
 *
 * @param door - The door asking.
 * @param session - The session gate's answer, or nothing when it proved no account.
 * @returns The caller's `account` part, to spread; empty when there is no account.
 */
export function memberAccount(
  door: MemberCaller['door'],
  session: SessionAnswer | undefined
): { readonly account?: MemberAccount } {
  if (session?.userId === undefined) return {};
  const route = door === 'route';
  const account: MemberAccount = {
    userId: session.userId,
    browserSession: route && session.credential === 'cookie',
    ...(route && session.credentialId !== undefined ? { keyId: session.credentialId } : {}),
    ...(session.legacyMcpKey ? { legacyMcpKey: true as const } : {}),
  };
  return { account };
}

/**
 * The one carrier of the session gate's answer into a capability context, and from one
 * context to the next: every door and every hop spreads this, never a bare `userId`, so the
 * legacy key's mark travels with the account it came with.
 *
 * @param session - The request's `user`, or the context being handed on.
 */
export function sessionAccountFacts(
  session: Pick<SessionAnswer, 'userId' | 'legacyMcpKey'> | undefined
): { readonly userId?: string; readonly legacyMcpKey?: true } {
  if (session?.userId === undefined) return {};
  return {
    userId: session.userId,
    ...(session.legacyMcpKey ? { legacyMcpKey: true as const } : {}),
  };
}

/** "Not a member", with today's refusal code where today's resolution refuses (§6.3). */
export interface NotAMember {
  readonly notAMember: true;
  readonly refusal?: string;
}

/** Who a resolved caller acts as in the rooms: the handle the rooms map to an author. */
export type ActsAs =
  | { readonly agent: { readonly agentPath: string; readonly displayName: string } }
  | { readonly owner: string }
  | { readonly operator: true }
  | { readonly human: string };

/**
 * Why a caller was refused, so the code that refused today can say today's
 * words: the codes repeat across doors with different sentences.
 * `directory-unwired` is a server whose startup put no directory in the slot.
 */
export type RefusalReason =
  | 'agent-unverified'
  | 'chat-without-agent'
  | 'named-nobody'
  | 'key-writes'
  | 'no-session-write'
  | 'legacy-key'
  | 'approval-retry'
  | 'directory-unwired';

/**
 * What {@link MemberDirectory.resolveMember} answers, in one of three shapes: a
 * member, with who it acts as; not a member, refused with today's code and its
 * reason; or not a member with no refusal, acting as an account that is not the
 * owner's (as a human author that is not the owner is today).
 */
export type Resolution =
  | { readonly member: Member; readonly actsAs: ActsAs }
  | { readonly notAMember: true; readonly refusal: string; readonly reason: RefusalReason }
  | { readonly notAMember: true; readonly actsAs: { readonly human: string } };

/** Who the member gate asks. The caller is always the server-set one; never an id from input. */
export interface MemberDirectory {
  /** The caller as a member of this space, or not a member, with today's refusal code where today's resolution refuses. */
  memberOf(caller: MemberCaller, space: SpaceInCall, access: 'read' | 'write'): Member | NotAMember;
  /** The space's Owner member's account, for code that reads who the owner is as data (the member gate's own reads). */
  ownerAccountOf(space: SpaceInCall): { accountId: string } | null;
  /** Whether the space has an Owner with an account yet. On a Mac: whether an owner account exists. */
  hasOwnerAccount(space: SpaceInCall): boolean;
  /**
   * Whether login is on for the space; on when it cannot be read. Only the member
   * checks read it (the directory's own ladder, and `memberMay`'s receipts rule): it
   * is never put on a handler's context, so no handler can branch on it.
   */
  loginOn(space: SpaceInCall): boolean;
  /**
   * The caller, resolved by today's ladder for its door (§6.3), with who it acts
   * as in the rooms and the reason behind a refusal. The rooms ask this.
   */
  resolveMember(caller: MemberCaller, access: 'read' | 'write'): Resolution;
}

/** The answer an empty slot gives: the code the rooms throw for a caller they cannot name. */
const UNWIRED: Resolution = {
  notAMember: true,
  refusal: 'UNIDENTIFIED_CALLER',
  reason: 'directory-unwired',
};

/** A slot no startup filled: every answer is "not a member" with a refusal, so callers refuse. */
const UNWIRED_DIRECTORY: MemberDirectory = {
  memberOf: () => ({ notAMember: true, refusal: UNWIRED.refusal }),
  ownerAccountOf: () => null,
  hasOwnerAccount: () => true,
  loginOn: () => true,
  resolveMember: () => UNWIRED,
};

let wired: MemberDirectory | undefined;

/**
 * Put a directory in the slot, or empty it. Startup wires the private-space
 * directory once (`startup/member-directory.ts`); tests wire the real one in
 * their setup and clear it after.
 *
 * @param next - The directory to answer from, or `undefined` to empty the slot.
 */
export function setMemberDirectory(next: MemberDirectory | undefined): void {
  wired = next;
}

/**
 * The directory in the slot. An empty slot answers every caller "not a member"
 * with a refusal, says an owner exists and that login is on, so nothing is let in
 * by default.
 */
export function memberDirectory(): MemberDirectory {
  return wired ?? UNWIRED_DIRECTORY;
}

/** Whether startup put a directory in the slot, for the boot check. */
export function memberDirectoryWired(): boolean {
  return wired !== undefined;
}
