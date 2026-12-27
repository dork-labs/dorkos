/**
 * The person gate (spec `computer-side-starts-alone` §7.5): the few front-door
 * checks computer-side code makes about a person, handed in rather than
 * imported from `core/auth`.
 *
 * The socket upgrade router and its credential gate, the browser viewers, the
 * session relay's dialer and the private browser authority each need to know
 * something about the person behind a request: whether the gate asks this
 * request for a credential, who a credential proves, whether the network may open
 * this socket, whether an owner exists, and to close what a sign-in held open
 * when it ends. The full server composes this interface from `core/auth` at
 * startup (`startup/person-gate.ts`). A computer entry serves no person, so it
 * composes none.
 *
 * **Unwired, it fails closed.** Every yes/no question answers the refusing
 * way: no request needs only "open" access, no credential proves anyone, the network
 * opens nothing, nobody owns this computer, it may not be exposed, and a live
 * connection that asks to be registered is closed at once, since nothing could
 * close it when its sign-in ends.
 *
 * `accessFor` can answer `'agent'` (an agent computer's own caller), but a
 * computer entry wires no gate today, so there every socket upgrade is
 * refused: it opens no gated socket yet, and item 8 decides who answers
 * `'agent'` there. Never wire a person gate on a computer entry to make a
 * socket work.
 *
 * A port (`PORTS` in `eslint-rules/import-boundary.js`): every computer-side
 * domain that serves a person imports it, so it imports no domain, only
 * types from outside `services/`.
 *
 * @module services/core/person-gate/person-gate
 */
import type { IncomingMessage } from 'node:http';
import type { RequestFacts } from '../../../http/request-facts.js';

/**
 * What a request needs at a gated surface: nothing (`open`), a person's
 * credential, an agent's (an agent computer), or nothing at all lets it in.
 */
type PersonGateAccess = 'open' | 'credential' | 'agent' | 'refused';

/**
 * A request's facts as the gate reads them: its raw headers, TCP peer and listener.
 *
 * @internal Exported for testing.
 */
export type PersonRequestFacts = Pick<RequestFacts, 'headers' | 'peerAddress' | 'ingress'>;

/** Who a credential proved, and which credential proved it (the session gate's `user`). */
export type PersonGateUser = NonNullable<RequestFacts['user']>;

/**
 * What the key a request presents proves (DOR-5313): no DorkOS credential, one
 * live per-user key and the program it names, or a refusal (`401`), the same
 * for every way a key fails.
 */
type PresentedKeyAnswer =
  | { readonly kind: 'none' }
  | { readonly kind: 'program'; readonly user: PersonGateUser }
  | { readonly kind: 'refused' };

/** A request's facts as the presented-key check reads them, raw headers included. */
type PresentedKeyFacts = PersonRequestFacts & { readonly rawHeaders?: readonly string[] };

/** A `stream` a client reopens when it drops, or a `terminal` holding a shell. */
type LiveConnectionKind = 'stream' | 'terminal';

/** Why a live thing closes: its credential ended, or what it may do changed. */
type LiveCloseReason = 'ended' | 'changed';

/** The account that owns this install. */
interface PersonAccount {
  /** The account id. */
  readonly id: string;
  /** Its display name. */
  readonly name: string;
}

/** The person a session cookie proved, at this computer. */
interface CookiePerson {
  /** The sign-in's session id (never its token). */
  readonly sessionId: string;
  /** The signed-in account. */
  readonly userId: string;
}

/**
 * A stored sign-in, read fresh: three fields and a digest the gate made of the
 * whole stored row on its own side. The row itself (its token and the rest)
 * never crosses the gate, so computer-side code never holds a sign-in's
 * stored secrets; a caller that must notice any change to the row compares
 * digests.
 */
interface PersonSessionRecord {
  /** The session id. */
  readonly id: string;
  /** The account it signs in. */
  readonly userId: string;
  /** When it ends. */
  readonly expiresAt: Date;
  /** SHA-256 (hex) of the whole stored row, made by the gate. */
  readonly digest: string;
}

/** The front-door checks computer-side code makes about a person. */
export interface PersonGate {
  /**
   * What this request needs at a gated surface, read per request from the
   * live settings. Unwired: `refused`.
   *
   * @param facts - The request's facts.
   */
  accessFor(facts: PersonRequestFacts): PersonGateAccess;
  /**
   * Who the request's session cookie or per-user API key proves. Never
   * throws. Unwired: nobody (`null`).
   *
   * @param facts - The request's facts.
   */
  verifyPerson(facts: PersonRequestFacts): Promise<PersonGateUser | null>;
  /**
   * The key a request presents, checked in every posture exactly as at the
   * HTTP gate (DOR-5313). Never throws. Unwired: refused.
   *
   * @param facts - The request's facts, raw headers included.
   */
  checkPresentedKey(facts: PresentedKeyFacts): Promise<PresentedKeyAnswer>;
  /**
   * Register one live thing a cookie session holds open, so ending the
   * sign-in closes it. Unwired: `close` runs at once.
   *
   * @param sessionId - The sign-in's session id.
   * @param userId - The signed-in account.
   * @param close - Ends it. Called at most once.
   * @param kind - What it is.
   * @returns Unregister, for when it ends by itself.
   */
  registerLiveConnection(
    sessionId: string,
    userId: string,
    close: () => void,
    kind?: LiveConnectionKind
  ): () => void;
  /**
   * Register one live thing with the credential that opened it, a sign-in or
   * a program's key, so it closes with it. Unwired: `close` runs at once.
   *
   * @param user - The identity the credential gate resolved.
   * @param close - Ends it. Called at most once.
   * @returns Unregister, for when it ends by itself.
   */
  registerWithCredential(
    user: PersonGateUser,
    close: (reason: LiveCloseReason) => void
  ): () => void;
  /**
   * Whether the network level refuses this socket upgrade. Unwired: `true`.
   *
   * @param req - The upgrade request.
   * @param pathname - The parsed pathname the router routes on.
   */
  refusesUpgradeFromNetwork(
    req: Pick<IncomingMessage, 'headers' | 'socket' | 'url'>,
    pathname: string
  ): boolean;
  /** Whether this computer may be reached from other devices. Unwired: `false`. */
  canExpose(): boolean;
  /**
   * The account that owns this install, or `null`. Unwired: `null`.
   *
   * A second way for the computer side to learn the owner, kept only until
   * member checks' G11 moves the private browser authority onto
   * `computerOwner.accountId()` (spec `member-checks` §9.2); it leaves this
   * gate then, so add no new reader of it.
   */
  ownerAccount(): PersonAccount | null;
  /**
   * The person a `Cookie` header's session proves, read from the store (no
   * cookie cache, no refresh), and only when that session works at this
   * computer. Unwired: `null`.
   *
   * @param cookie - The raw `Cookie` header.
   */
  cookiePersonAtThisComputer(cookie: string | undefined): Promise<CookiePerson | null>;
  /**
   * The stored sign-in with this id, or `null`. Unwired: `null`.
   *
   * @param sessionId - The session id.
   */
  sessionRecord(sessionId: string): PersonSessionRecord | null;
}

/** Close what nothing could close later. */
function closeAtOnce(close: () => void): () => void {
  try {
    close();
  } catch {
    // Closing is best effort; nothing stays registered either way.
  }
  return () => {};
}

/**
 * The person gate before startup hands one over: every answer refuses.
 *
 * @internal Exported for testing.
 */
export const UNWIRED_PERSON_GATE: PersonGate = Object.freeze({
  accessFor: () => 'refused' as const,
  verifyPerson: async () => null,
  checkPresentedKey: async () => ({ kind: 'refused' as const }),
  registerLiveConnection: (_sessionId: string, _userId: string, close: () => void) =>
    closeAtOnce(close),
  registerWithCredential: (_user: PersonGateUser, close: (reason: LiveCloseReason) => void) =>
    closeAtOnce(() => close('ended')),
  refusesUpgradeFromNetwork: () => true,
  canExpose: () => false,
  ownerAccount: () => null,
  cookiePersonAtThisComputer: async () => null,
  sessionRecord: () => null,
});

let wired: PersonGate | undefined;

/**
 * Hand computer-side code the person gate, or clear it.
 *
 * @param next - The gate, or `undefined` to clear it.
 */
export function setPersonGate(next: PersonGate | undefined): void {
  wired = next;
}

/** The person gate, or the refusing one before startup hands it over. */
export function personGate(): PersonGate {
  return wired ?? UNWIRED_PERSON_GATE;
}
