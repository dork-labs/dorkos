/**
 * Who is calling, for to-dos and agents' own promises (DOR-3088): the one place either answer is made.
 *
 * - {@link callerAgentId}: the calling agent's Mesh id. Today it comes from the verified identity's
 *   agent home. DOR-3640 replaces that with a server-issued principal; when it lands, this
 *   function is the only thing that changes. `assigned_by`, the per-assigner caps and the "only
 *   your own to-dos" gate all read it, and nothing else may work the id out on its own.
 * - {@link personProof}: whether an HTTP request proves the person who owns this DorkOS. Once an
 *   owner account exists, only the owner's own session cookie does. This computer's open gate does
 *   not: any program here can reach it with no agent headers, and it must not mint `person`
 *   authority. With no owner account nobody can sign in, so the person at this computer is the
 *   person, by the front door's own rule. A request from the network that the shared network hold
 *   holds never is (DOR-5070): a to-do runs at the agent's own level, so it follows the same rule
 *   as a message from that device.
 *
 * @module services/todos/caller
 */
import { clearsTheAgentBar, personHereRefusal } from '../../lib/caller-authority.js';
import { isMarkedCrossSite, isTrustedRequestOrigin } from '../../lib/http/person-bar.js';
import { isInstallOwner } from '../core/auth/install-owner.js';
import {
  isOwnerSignInOnNetwork,
  networkTurnHeld,
  type NetworkTurnFacts,
} from '../core/auth/sessions/network-turn-ceiling.js';
import { presentsAgentIdentity } from '../../lib/http/agent-identity-header.js';

/** The verified identity a caller presented, as the capability context and request facts carry it. */
export interface CallerIdentity {
  /** The agent's home folder, verified by its identity token. */
  readonly agentPath: string;
  /** Set when the identity no longer acts: its token expired, or the agent was revoked. */
  readonly inactive?: string | boolean;
}

/** The calling agent's Mesh id, or why there is none. */
export type CallerAgent =
  | { readonly ok: true; readonly agentId: string }
  | { readonly ok: false; readonly code: 'NO_AGENT' | 'UNKNOWN_AGENT' };

/**
 * The calling agent's Mesh id, from its verified identity. Never from a request body.
 *
 * @param identity - The verified identity, if any.
 * @param agentIdForPath - Mesh's lookup from an agent home to its id.
 */
export function callerAgentId(
  identity: CallerIdentity | undefined,
  agentIdForPath: (agentPath: string) => string | undefined
): CallerAgent {
  if (!identity || identity.inactive) return { ok: false, code: 'NO_AGENT' };
  const agentId = agentIdForPath(identity.agentPath);
  return agentId ? { ok: true, agentId } : { ok: false, code: 'UNKNOWN_AGENT' };
}

/**
 * Whether a request proves the owner in person: no agent identity, no approval token, the
 * owner's own session cookie (the sign-in, or the step-up that leaves the same cookie), and not
 * a network request the network hold holds. From the network only a sign-in the owner let run agents
 * proves the person, the same rule every path that starts a turn asks (`networkTurnHeld`). On an
 * install with no owner account, the person at this computer proves it with no sign-in
 * ({@link ownerlessPersonHere}).
 *
 * @param facts - The request's facts.
 */
export function personProof(
  facts: Parameters<typeof clearsTheAgentBar>[0] & NetworkTurnFacts
): boolean {
  if (presentsAgentIdentity(facts)) return false;
  if (!clearsTheAgentBar(facts)) return false;
  if (networkTurnHeld(facts)) return false;
  if (facts.user) return facts.user.credential === 'cookie' && isInstallOwner(facts.user);
  return ownerlessPersonHere(facts);
}

/**
 * Whether a request with no sign-in is the person at this computer of an install with no owner
 * account (ADR 261215-195850, the owner 2026-12-15: "If sign in is turned off, then we
 * shouldn't need somebody signed in to interact"). Nobody can sign in there, so the front door's
 * own rule decides ({@link personHereRefusal}: at this computer, the open gate, no agent, approval
 * token or program credential), plus the person bar's trusted-`Origin` test, so another site's page
 * never stands for the person.
 *
 * The rule is asked as for a change, whatever the request's method: a change at this computer
 * needs the owner's session once an owner exists (`personSessionRequired`, whose owner lookup
 * fails closed), so this passes only with no owner account, and a read never proves more than a
 * change would. It is asked on a copy of the headers, so the step-up note a refusal leaves
 * (`notePersonSessionMissing`) never lands on a request this answer only informs.
 *
 * @param facts - The request's facts.
 */
export function ownerlessPersonHere(
  facts: Parameters<typeof clearsTheAgentBar>[0] & NetworkTurnFacts
): boolean {
  if (facts.user) return false;
  if (isMarkedCrossSite(facts.headers) || !isTrustedRequestOrigin(facts.headers.origin)) {
    return false;
  }
  return (
    personHereRefusal({ ...facts, headers: { ...facts.headers }, method: 'POST' }) === undefined
  );
}

/**
 * Whether a request is the owner's own sign-in on a network device the network hold holds (DOR-5070,
 * Security's option 1): their cookie, from the app's own page, on a device not let run agents.
 * It never proves the person ({@link personProof} stays false), so it mints no `person`
 * authority. The capability mount hands it to a `person-held` capability as a request fact
 * (`context.request.heldNetworkOwner`), and a person's to-do writes treat it as an unproven person
 * with the no-owner allowance: it may also finish, reopen, note or reorder a to-do assigned to the
 * person (`todo-policy`). It may make a to-do for the person, at the lowest power, but never give
 * an agent work: a to-do for an agent, or a change or answer on an agent's promise, is refused
 * `person_only` (`mayGiveAgentWork`, Security 2026-11-25), or anyone on the network could.
 *
 * @param facts - The request's facts.
 */
export function heldNetworkOwner(
  facts: Parameters<typeof clearsTheAgentBar>[0] & NetworkTurnFacts
): boolean {
  if (!clearsTheAgentBar(facts)) return false;
  return networkTurnHeld(facts) && isOwnerSignInOnNetwork(facts);
}
