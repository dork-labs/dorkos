/**
 * The member gate for a hand route that is not yet a capability (spec `member-checks`
 * §7.5). A pending route with an owner check asks the same `memberGate` the registry
 * runs, through this one helper: it builds the route door's caller from the request's
 * facts and the space from the one builder, and names the route's action (an id of
 * the form a capability would have, a tier and an area). The predicate, the
 * directory, the refusal and the audit line are the gate's own.
 *
 * Each call names its route (`'GET /api/…'`); the census
 * (`__tests__/member-gate-routes.test.ts`) holds every named route to item 1's
 * pending list. As item 1 converts a route, its call moves into the registry with it;
 * when the list holds none of them, this helper goes.
 *
 * @module http/member-gate
 */
import type { Context } from 'hono';
import { problem } from '@dorkos/http-kit';
import type { CapabilityTier } from '@dorkos/shared/capabilities';
import type { PermissionAreaId } from '@dorkos/shared/permissions';
import { recordAudit } from '../services/audit/audit-trail.js';
import { memberGateRuns } from '../services/core/agent-computer/hub-owned.js';
import {
  memberListFilter,
  SPACE_NOT_FOUND,
  spaceInCall,
  type MemberListFilter,
} from '../services/core/capabilities/index.js';
import type { MemberCaller } from '../services/core/member-checks/member-directory.js';
import {
  memberGate,
  memberMay,
  type GateMember,
  type NamedActionName,
} from '../services/core/member-checks/member-gate.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import { honoRequestFacts, type RequestFacts, type RequestFactsEnv } from './request-facts.js';

/** A pending route's action, named the way a capability would be. */
export interface RouteAction {
  /** An id of the form a capability would have (`domain.verb`). */
  readonly id: string;
  /** Its tier. */
  readonly tier: CapabilityTier;
  /** Its area, or `null` for none. */
  readonly area: PermissionAreaId | null;
}

/**
 * The route door's caller (§6.2), from the request's facts, the way the rooms'
 * `resolveCaller` builds it. An inactive identity is a token that cannot be verified;
 * the agent's id is `null` here, as at the registry's gate (DOR-5316).
 *
 * @param facts - The request's facts.
 */
export function routeCaller(
  facts: Pick<RequestFacts, 'headers' | 'agentIdentity' | 'user'>
): MemberCaller {
  const identity =
    facts.agentIdentity && !facts.agentIdentity.inactive ? facts.agentIdentity : undefined;
  const session = facts.user;
  return {
    door: 'route',
    ...(identity
      ? {
          agent: {
            agentId: null,
            roomsHandle: { agentPath: identity.agentPath, displayName: identity.displayName },
          },
        }
      : {}),
    agentTokenPresented: presentsAgentIdentity(facts),
    ...(session
      ? {
          account: {
            userId: session.userId,
            browserSession: session.credential === 'cookie',
            ...(session.credentialId !== undefined ? { keyId: session.credentialId } : {}),
          },
        }
      : {}),
  };
}

/**
 * Run the member gate for a pending hand route. Answers the member to hand on, or the
 * response to send: `403 forbidden` with the gate's sentence (§7.3). On an agent
 * computer the gate does not run (§5.3), and there is no member to hand on.
 *
 * @param c - The request.
 * @param route - The route, as item 1's pending list names it (`'GET /api/…'`); the
 *   census reads it, and a refusal's audit line names it.
 * @param action - The route's action.
 */
export function memberGateForRoute(
  c: Context<RequestFactsEnv>,
  route: string,
  action: RouteAction
): { member: GateMember | undefined } | Response {
  if (!memberGateRuns()) return { member: undefined };
  const space = spaceInCall();
  if (!space) return problem(c, 'not_found', { detail: SPACE_NOT_FOUND.error });
  const gate = memberGate(action, undefined, routeCaller(honoRequestFacts(c)), space, (line) =>
    recordAudit({ ...line, summary: `${line.summary} (${route})` })
  );
  if (!gate.allowed) return problem(c, 'forbidden', { detail: gate.refusal.error });
  return { member: gate.member };
}

/**
 * Whether a pending hand route's caller may do a named action (§7.2, §8.5): `memberMay`
 * over the member {@link memberGateForRoute} handed on, the space from the one builder
 * and the request's caller facts. With no member (an agent computer) it says no.
 *
 * @param c - The request.
 * @param member - What `memberGateForRoute` answered for this request.
 * @param name - The named action the site asks.
 */
export function memberMayAtRoute(
  c: Context<RequestFactsEnv>,
  member: GateMember | undefined,
  name: NamedActionName
): boolean {
  const { user, agentIdentity } = honoRequestFacts(c);
  const context = {
    member,
    space: spaceInCall() ?? undefined,
    ...(user ? { userId: user.userId } : {}),
    ...(agentIdentity ? { identity: agentIdentity } : {}),
  };
  return memberMay(context, name);
}

/**
 * The member filter for a pending hand route that lists capabilities (§7.4): the
 * route door's caller from the request's facts, for the space from the one builder.
 * No filter on an agent computer, where the gate does not run (§5.3). Its call leaves
 * with the route when item 1 converts it.
 *
 * @param c - The request.
 * @param route - The route, as item 1's pending list names it; the census reads it.
 */
export function memberListFilterForRoute(
  c: Context<RequestFactsEnv>,
  // Read by the census, not here: it names the pending route this call belongs to.
  _route: string
): MemberListFilter {
  return memberListFilter(routeCaller(honoRequestFacts(c)));
}
