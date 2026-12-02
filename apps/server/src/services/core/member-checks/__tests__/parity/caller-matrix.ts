/**
 * The parity table's caller matrix (spec `member-checks` V27): every kind of caller a moving
 * owner check meets today, written once for every step's parity rows (G7 to G11).
 *
 * A cell is a caller and its posture (an owner account or not, login on or off). It carries
 * the request's facts as the `/api` chain leaves them, and the capability context is built
 * from those facts the way the HTTP mount builds it. A step's literal table is keyed by the
 * cell's id, so an id never changes once a table names it. Every name here is made up.
 *
 * @module services/core/member-checks/__tests__/parity/caller-matrix
 */
import type { CapabilityInvocationContext } from '../../../capabilities/index.js';
import type { RequestFacts } from '../../../../../http/request-facts.js';
import { presentsAgentIdentity } from '../../../../../lib/http/agent-identity-header.js';
import { capabilityRequestFacts } from '../../../../../routes/capability-dispatch.js';

/** The owner's account id in every cell where an owner exists. */
export const OWNER_ACCOUNT = 'account-owner';
/** An account that is not the owner's. */
export const OTHER_ACCOUNT = 'account-other';
/** The agent every agent cell presents. */
export const PARITY_AGENT = {
  agentPath: '/made-up/agents/scout',
  displayName: 'Scout',
  createdAt: '2026-11-01T00:00:00.000Z',
} as const;

/** Where the request came from. */
export type ParityPlace = 'this-computer' | 'wifi' | 'another-device';

/** What the caller presents. A `marked` agent is in a turn that read words from outside. */
export type ParityCredential =
  | { readonly kind: 'none' | 'key' | 'peer' }
  | { readonly kind: 'session'; readonly account: 'owner' | 'other' }
  | {
      readonly kind: 'agent';
      readonly token: 'live' | 'revoked' | 'unresolved';
      readonly marked?: true;
    };

/** One cell of the matrix. */
export interface ParityCell {
  readonly id: string;
  readonly ownerExists: boolean;
  readonly loginOn: boolean;
  readonly place: ParityPlace;
  readonly credential: ParityCredential;
  /**
   * Whether the `/api` session gate lets this caller reach a route. Where it does not (401
   * first), the route's own check is still run "if reached", so a step cannot change it.
   */
  readonly reachesApi: boolean;
}

/** A cell: by default an owner exists, login is off, at this computer, reaching `/api`. */
export const cell = <const Id extends string>(
  id: Id,
  credential: ParityCredential,
  posture: Partial<Omit<ParityCell, 'id' | 'credential'>> = {}
) =>
  ({
    id,
    credential,
    ownerExists: true,
    loginOn: false,
    place: 'this-computer',
    reachesApi: true,
    ...posture,
  }) satisfies ParityCell;

const OWNER_SESSION = { kind: 'session', account: 'owner' } as const;
const OTHER_SESSION = { kind: 'session', account: 'other' } as const;
const NOTHING = { kind: 'none' } as const;

/**
 * The matrix (V27): a person with a session and without one, login on and off, at this
 * computer, on the network and on another device; an agent of the owner, from a marked turn, and
 * one whose token did not verify (unresolved, revoked); a program with a key and an outside
 * peer, login on and off; a caller with nothing before and after an owner exists; and a
 * signed-in account that is not the owner's, with login on and on the network with login off
 * (which cannot occur on a Mac today: registration closes after the first account).
 */
export const PARITY_CELLS = [
  cell('owner-session-here-login-off', OWNER_SESSION),
  cell('owner-session-here-login-on', OWNER_SESSION, { loginOn: true }),
  cell('owner-session-network', OWNER_SESSION, { place: 'wifi' }),
  cell('owner-session-another-device', OWNER_SESSION, { place: 'another-device' }),
  cell('nothing-no-owner', NOTHING, { ownerExists: false }),
  cell('nothing-login-off', NOTHING),
  cell('nothing-login-on', NOTHING, { loginOn: true, reachesApi: false }),
  cell('agent-clean', { kind: 'agent', token: 'live' }),
  cell('agent-marked', { kind: 'agent', token: 'live', marked: true }),
  cell('agent-unresolved', { kind: 'agent', token: 'unresolved' }),
  cell('agent-revoked', { kind: 'agent', token: 'revoked' }),
  cell('program-login-off', { kind: 'key' }),
  cell('program-login-on', { kind: 'key' }, { loginOn: true }),
  cell('peer-login-off', { kind: 'peer' }, { reachesApi: false }),
  cell('peer-login-on', { kind: 'peer' }, { loginOn: true, reachesApi: false }),
  cell('other-account-login-on', OTHER_SESSION, { loginOn: true }),
  // The network asks for a credential whatever the login setting says.
  cell('other-account-network-login-off', OTHER_SESSION, { place: 'wifi' }),
] as const;

/** A cell's id. */
export type ParityCellId = (typeof PARITY_CELLS)[number]['id'];

/**
 * The cells V18 and V19 add for G10, kept apart so G7's table needs no new rows: the owner on
 * the network and on another device with login on too; a program at this computer before any owner
 * exists, login off and on (no key can verify then, so the gate answers 401 first and its row is
 * "if reached"); a second account signed in at this computer with login off, where a read
 * asks for no session and only the identity test tells it from the owner; and a second account
 * on another device over an encrypted connection, login off and on (Security, t2d).
 */
export const G10_EXTRA_CELLS = [
  cell('owner-session-network-login-on', OWNER_SESSION, { place: 'wifi', loginOn: true }),
  cell('owner-session-another-device-login-on', OWNER_SESSION, {
    place: 'another-device',
    loginOn: true,
  }),
  cell('program-no-owner-login-off', { kind: 'key' }, { ownerExists: false, reachesApi: false }),
  cell(
    'program-no-owner-login-on',
    { kind: 'key' },
    { ownerExists: false, loginOn: true, reachesApi: false }
  ),
  cell('other-account-here-login-off', OTHER_SESSION),
  cell('other-account-another-device-login-off', OTHER_SESSION, { place: 'another-device' }),
  cell('other-account-another-device-login-on', OTHER_SESSION, {
    place: 'another-device',
    loginOn: true,
  }),
] as const;

/** A cell id of G10's table: the matrix and its extra cells. */
export type G10CellId = ParityCellId | (typeof G10_EXTRA_CELLS)[number]['id'];

/** The transport facts of each place, as the gate matrix's callers carry them. */
const PLACES: Readonly<Record<ParityPlace, Partial<RequestFacts> & { host: string }>> = {
  'this-computer': { host: 'localhost:4242', peerAddress: '127.0.0.1', ingress: 'direct' },
  wifi: { host: '192.168.1.20:4243', peerAddress: '192.168.1.31', ingress: 'wifi' },
  'another-device': { host: 'localhost:4242', peerAddress: '127.0.0.1', ingress: 'managed' },
};

/**
 * A cell's request facts as the `/api` chain leaves them: the session gate's `user` (a
 * cookie or a verified key), the agent-identity step's `agentIdentity` (live or revoked;
 * none for a token that did not resolve) and the raw headers.
 */
export function requestFactsOf(target: ParityCell, method: string): RequestFacts {
  const { host, peerAddress, ingress = 'direct' } = PLACES[target.place];
  const c = target.credential;
  const userId = 'account' in c && c.account === 'other' ? OTHER_ACCOUNT : OWNER_ACCOUNT;
  const headers = {
    host,
    ...(c.kind === 'session' && { cookie: 'better-auth.session_token=made-up-session' }),
    ...(c.kind === 'key' && { authorization: 'Bearer made-up-owner-key' }),
    ...(c.kind === 'peer' && { authorization: 'Bearer made-up-peer-credential' }),
    ...(c.kind === 'agent' && { 'x-dorkos-agent': `made-up-${c.token}-token` }),
  };
  const user: RequestFacts['user'] =
    c.kind === 'session'
      ? { userId, credential: 'cookie', sessionId: `sign-in-${c.account}` }
      : c.kind === 'key' && target.ownerExists // with no owner, no key verifies
        ? { userId, credential: 'api-key', credentialId: 'key-owner' }
        : undefined;
  const revoked =
    c.kind === 'agent' && c.token === 'revoked' ? { inactive: 'revoked' as const } : {};
  const agentIdentity =
    c.kind === 'agent' && c.token !== 'unresolved' ? { ...PARITY_AGENT, ...revoked } : undefined;
  const transport = { peerAddress, forwardedAddress: peerAddress, connectionEncrypted: false };
  return { ...transport, headers, ingress, method, user, agentIdentity };
}

/**
 * A cell's capability context as the HTTP mount hands it to `registry.invoke`: the agent
 * identity as resolved, whether a token came at all, the signed-in account, the request's
 * derived facts, and a marked turn's chat session id as the in-session door sets it.
 */
export function capabilityContextOf(
  target: ParityCell,
  method: string
): CapabilityInvocationContext {
  const facts = requestFactsOf(target, method);
  const { credential } = target;
  return {
    ...(facts.agentIdentity ? { identity: facts.agentIdentity } : {}),
    ...(presentsAgentIdentity(facts) ? { agentIdentityPresented: true } : {}),
    ...(facts.user ? { userId: facts.user.userId } : {}),
    ...(credential.kind === 'agent' && credential.marked ? { sessionId: 'session-marked' } : {}),
    request: capabilityRequestFacts(facts),
  };
}
