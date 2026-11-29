/**
 * The parity table's caller matrix (spec `member-checks` V27): every kind of caller a
 * moving owner check meets today, written once, for every step's parity rows (G7 to G11).
 *
 * A cell is a caller and the posture it lives in: whether an owner account exists and
 * whether login is on. It carries the request's facts as the `/api` chain leaves them
 * (the session gate's `user`, the agent-identity step's `agentIdentity`, the raw headers,
 * where the request came from), and the capability context is built from those facts the
 * way the HTTP mount builds it ({@link capabilityContextOf}). Each cell has a stable id: a
 * step's literal table is keyed by it, so a cell's id never changes once a table names it.
 *
 * Every name and id here is made up.
 *
 * @module services/core/member-checks/__tests__/parity/caller-matrix
 */
import type { CapabilityInvocationContext } from '../../../capabilities/index.js';
import type { RequestFacts } from '../../../../../http/request-facts.js';
import { presentsAgentIdentity } from '../../../../../lib/http/agent-identity-header.js';
import { capabilityRequestFacts } from '../../../../../routes/capability-dispatch.js';

/** The owner's account id in every cell where an owner exists. */
export const OWNER_ACCOUNT = 'account-owner';

/** An account that is not the owner's, for the one cell that signs in as it. */
export const OTHER_ACCOUNT = 'account-other';

/** The agent every agent cell presents. */
export const PARITY_AGENT = {
  agentPath: '/made-up/agents/scout',
  displayName: 'Scout',
  createdAt: '2026-11-01T00:00:00.000Z',
} as const;

/** The chat session id of a turn that read words from outside the team. */
export const MARKED_SESSION = 'session-marked-turn';

/** Where the request came from. */
export type ParityPlace = 'this-computer' | 'wifi' | 'another-device';

/** What the caller presents. */
export type ParityCredential =
  /** Nothing: no session, no key, no agent token. */
  | { readonly kind: 'none' }
  /** A browser session (cookie) of the owner's account, or of another account. */
  | { readonly kind: 'session'; readonly account: 'owner' | 'other' }
  /** The owner's per-user API key: a program. */
  | { readonly kind: 'key' }
  /**
   * An agent token: one that resolved to a live agent, one that resolved to a revoked agent,
   * or one that did not resolve at all. `marked` is a turn that read words from outside.
   */
  | {
      readonly kind: 'agent';
      readonly token: 'live' | 'revoked' | 'unresolved';
      readonly marked?: true;
    }
  /** An outside peer's credential (the MCP key or the local MCP token), never a user's key. */
  | { readonly kind: 'peer' };

/** One cell of the matrix. */
export interface ParityCell {
  /** The stable id a literal table is keyed by. */
  readonly id: string;
  /** Who this is, in plain words. */
  readonly says: string;
  /** Whether an owner account exists. */
  readonly ownerExists: boolean;
  /** Whether login is on (`auth.enabled`). */
  readonly loginOn: boolean;
  /** Where the request came from. */
  readonly place: ParityPlace;
  /** What it presents. */
  readonly credential: ParityCredential;
  /**
   * Whether the `/api` session gate lets this caller reach a route at all. Where it does not
   * (401 first), a route's own check is still run, as "if reached": the table records what
   * the check itself answers, so a step that moves it cannot change that either.
   */
  readonly reachesApi: boolean;
}

/**
 * The matrix (V27): a person with a session and without one, login on and off, at this
 * computer, on Wi-Fi and on another device; an agent of the owner, an agent from a marked
 * turn, an agent whose token did not verify (unresolved, and revoked); a program with a key,
 * login on and off; an outside peer, login on and off; a caller with nothing, before and
 * after an owner exists; and a signed-in account that is not the owner's, at this computer
 * with login on and on Wi-Fi with login off (which cannot occur on a Mac today, since
 * registration closes after the first account, and are held so a step that moves an account
 * check sees them).
 */
export const PARITY_CELLS = [
  {
    id: 'owner-session-here-login-off',
    says: "the owner's browser session at this computer, login off",
    ownerExists: true,
    loginOn: false,
    place: 'this-computer',
    credential: { kind: 'session', account: 'owner' },
    reachesApi: true,
  },
  {
    id: 'owner-session-here-login-on',
    says: "the owner's browser session at this computer, login on",
    ownerExists: true,
    loginOn: true,
    place: 'this-computer',
    credential: { kind: 'session', account: 'owner' },
    reachesApi: true,
  },
  {
    id: 'owner-session-wifi',
    says: "the owner's browser session on Wi-Fi",
    ownerExists: true,
    loginOn: false,
    place: 'wifi',
    credential: { kind: 'session', account: 'owner' },
    reachesApi: true,
  },
  {
    id: 'owner-session-another-device',
    says: "the owner's browser session on another device, over remote access",
    ownerExists: true,
    loginOn: false,
    place: 'another-device',
    credential: { kind: 'session', account: 'owner' },
    reachesApi: true,
  },
  {
    id: 'nothing-no-owner',
    says: 'a caller with nothing at this computer, before an owner exists',
    ownerExists: false,
    loginOn: false,
    place: 'this-computer',
    credential: { kind: 'none' },
    reachesApi: true,
  },
  {
    id: 'nothing-login-off',
    says: 'a caller with nothing at this computer, login off, an owner exists',
    ownerExists: true,
    loginOn: false,
    place: 'this-computer',
    credential: { kind: 'none' },
    reachesApi: true,
  },
  {
    id: 'nothing-login-on',
    says: 'a caller with nothing at this computer, login on',
    ownerExists: true,
    loginOn: true,
    place: 'this-computer',
    credential: { kind: 'none' },
    reachesApi: false,
  },
  {
    id: 'agent-clean',
    says: 'an agent of the owner, in a clean turn',
    ownerExists: true,
    loginOn: false,
    place: 'this-computer',
    credential: { kind: 'agent', token: 'live' },
    reachesApi: true,
  },
  {
    id: 'agent-marked',
    says: 'an agent of the owner, in a turn that read words from outside',
    ownerExists: true,
    loginOn: false,
    place: 'this-computer',
    credential: { kind: 'agent', token: 'live', marked: true },
    reachesApi: true,
  },
  {
    id: 'agent-unresolved',
    says: 'an agent token that did not verify (unknown)',
    ownerExists: true,
    loginOn: false,
    place: 'this-computer',
    credential: { kind: 'agent', token: 'unresolved' },
    reachesApi: true,
  },
  {
    id: 'agent-revoked',
    says: 'an agent token that names a revoked agent',
    ownerExists: true,
    loginOn: false,
    place: 'this-computer',
    credential: { kind: 'agent', token: 'revoked' },
    reachesApi: true,
  },
  {
    id: 'program-login-off',
    says: "a program with the owner's key, login off",
    ownerExists: true,
    loginOn: false,
    place: 'this-computer',
    credential: { kind: 'key' },
    reachesApi: true,
  },
  {
    id: 'program-login-on',
    says: "a program with the owner's key, login on",
    ownerExists: true,
    loginOn: true,
    place: 'this-computer',
    credential: { kind: 'key' },
    reachesApi: true,
  },
  {
    id: 'peer-login-off',
    says: 'an outside peer with its MCP credential, login off',
    ownerExists: true,
    loginOn: false,
    place: 'this-computer',
    credential: { kind: 'peer' },
    reachesApi: false,
  },
  {
    id: 'peer-login-on',
    says: 'an outside peer with its MCP credential, login on',
    ownerExists: true,
    loginOn: true,
    place: 'this-computer',
    credential: { kind: 'peer' },
    reachesApi: false,
  },
  {
    id: 'other-account-login-on',
    says: 'a browser session of an account that is not the owner, login on',
    ownerExists: true,
    loginOn: true,
    place: 'this-computer',
    credential: { kind: 'session', account: 'other' },
    reachesApi: true,
  },
  {
    // The gate asks Wi-Fi for a credential whatever the login setting says, so the receipt
    // route reads "login on" (`credentialGated`) where the directory reads "login off".
    id: 'other-account-wifi-login-off',
    says: 'a browser session of an account that is not the owner, on Wi-Fi, login off',
    ownerExists: true,
    loginOn: false,
    place: 'wifi',
    credential: { kind: 'session', account: 'other' },
    reachesApi: true,
  },
] as const satisfies readonly ParityCell[];

/** A cell's id. */
export type ParityCellId = (typeof PARITY_CELLS)[number]['id'];

/** The transport facts of each place, as the gate matrix's callers carry them. */
const PLACES: Readonly<
  Record<
    ParityPlace,
    Pick<RequestFacts, 'peerAddress' | 'forwardedAddress' | 'ingress' | 'connectionEncrypted'> & {
      readonly host: string;
    }
  >
> = {
  'this-computer': {
    host: 'localhost:4242',
    peerAddress: '127.0.0.1',
    forwardedAddress: '127.0.0.1',
    ingress: 'direct',
    connectionEncrypted: false,
  },
  wifi: {
    host: '192.168.1.20:4243',
    peerAddress: '192.168.1.31',
    forwardedAddress: '192.168.1.31',
    ingress: 'wifi',
    connectionEncrypted: false,
  },
  'another-device': {
    host: 'localhost:4242',
    peerAddress: '127.0.0.1',
    forwardedAddress: '127.0.0.1',
    ingress: 'managed',
    connectionEncrypted: false,
  },
};

/**
 * The request's facts for a cell, as the `/api` chain leaves them for a handler: the session
 * gate's `user` (a cookie or a verified key, in every posture), the agent-identity step's
 * `agentIdentity` (live or revoked; none for a token that did not resolve) and the raw headers.
 *
 * @param cell - The cell.
 * @param method - The site's request method: it decides whether a person bar asks for a session.
 */
export function requestFactsOf(cell: ParityCell, method: string): RequestFacts {
  const { host, ...place } = PLACES[cell.place];
  const { credential } = cell;
  const headers: Record<string, string> = { host };
  let user: RequestFacts['user'];
  let agentIdentity: RequestFacts['agentIdentity'];
  switch (credential.kind) {
    case 'session': {
      const userId = credential.account === 'owner' ? OWNER_ACCOUNT : OTHER_ACCOUNT;
      headers.cookie = 'better-auth.session_token=made-up-session';
      user = { userId, credential: 'cookie', sessionId: `sign-in-${credential.account}` };
      break;
    }
    case 'key':
      headers.authorization = 'Bearer made-up-owner-key';
      user = { userId: OWNER_ACCOUNT, credential: 'api-key', credentialId: 'key-owner' };
      break;
    case 'agent':
      headers['x-dorkos-agent'] = `made-up-${credential.token}-token`;
      if (credential.token === 'live') agentIdentity = { ...PARITY_AGENT };
      if (credential.token === 'revoked') agentIdentity = { ...PARITY_AGENT, inactive: 'revoked' };
      break;
    case 'peer':
      headers.authorization = 'Bearer made-up-peer-credential';
      break;
    case 'none':
      break;
  }
  return { ...place, headers, method, user, agentIdentity };
}

/**
 * The capability context for a cell, the way the HTTP mount hands it to `registry.invoke`
 * (`routes/capability-dispatch.ts`): the agent identity as resolved (live or inactive),
 * whether a token was presented at all, the signed-in account, and the request's derived
 * facts. A marked turn's chat session id rides on it as the in-session door sets it.
 *
 * @param cell - The cell.
 * @param method - The capability's HTTP method.
 */
export function capabilityContextOf(cell: ParityCell, method: string): CapabilityInvocationContext {
  const facts = requestFactsOf(cell, method);
  const marked = cell.credential.kind === 'agent' && cell.credential.marked === true;
  return {
    ...(facts.agentIdentity ? { identity: facts.agentIdentity } : {}),
    ...(presentsAgentIdentity(facts) ? { agentIdentityPresented: true } : {}),
    ...(facts.user ? { userId: facts.user.userId } : {}),
    ...(marked ? { sessionId: MARKED_SESSION } : {}),
    request: capabilityRequestFacts(facts),
  };
}
