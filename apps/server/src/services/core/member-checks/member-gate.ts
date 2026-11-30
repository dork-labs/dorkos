/**
 * The member gate (spec `member-checks` §7) and `memberMay` (§7.2, §8.5).
 *
 * A port in the import boundary's sense (`eslint-rules/import-boundary.js`, `PORTS`),
 * though not a swappable seam: a pure decision over the shared predicate
 * (`mayMember`) and the member directory's port, imported by the registry, the hand
 * tools' gate and the hand-route helper, and by the moved sites from G7. It imports
 * no domain, only shared types, the directory port and the named-action table beside
 * it; whatever it writes, it writes through the function its caller hands it.
 *
 * On a Mac it refuses no one: the space is private, and a caller the directory
 * answers "not a member" passes to its door as `outside` (§4.4).
 *
 * @module services/core/member-checks/member-gate
 */
import type { CapabilityTier } from '@dorkos/shared/capabilities';
import {
  mayMember,
  type Member,
  type MemberVerdict,
  type PermissionAreaId,
  type SpaceInCall,
} from '@dorkos/shared/permissions';
import { memberDirectory, type MemberCaller, type MemberDirectory } from './member-directory.js';
import { NAMED_ACTIONS, type NamedActionName, type NamedActionRow } from './named-actions.js';

export type { NamedActionName } from './named-actions.js';

/** What a caller the gate refuses is told, on every surface (§7.3). */
export const NOT_ALLOWED_IN_SPACE = {
  error: "Your level in this space doesn't allow that. Ask an owner of this space.",
  code: 'NOT_ALLOWED_IN_SPACE',
} as const;

/** The member the gate hands on: the directory's member for this call, or `outside`. */
export type GateMember = Member | 'outside';

/** What the gate reads of the action asked for: a capability, a hand tool, or a named route action. */
export interface GatedAction {
  /** Its id, as a capability's would be. */
  readonly id: string;
  /** Its fixed tier. */
  readonly tier: CapabilityTier;
  /** Its own area, or `null` for none. */
  readonly area: PermissionAreaId | null;
  /** The other areas one call reaches, from its parsed input. */
  readonly areasForInput?: (input: unknown) => readonly PermissionAreaId[];
}

/** The caller facts a capability's context carries, as the gate reads them. */
export interface CapabilityCallerFacts {
  /** The verified agent identity, live or not. */
  readonly identity?: {
    readonly agentPath: string;
    readonly displayName: string;
    readonly inactive?: unknown;
  };
  /** Whether an agent token was presented, verified or not. */
  readonly agentIdentityPresented?: boolean;
  /** The calling chat's session id. */
  readonly sessionId?: string;
  /** The signed-in account the session gate proved. */
  readonly userId?: string;
}

/** The one audit line a refusal writes (§7.2), shaped for the audit trail's `recordAudit`. */
export interface MemberGateRefusalLine {
  readonly action: string;
  readonly operation: 'execute';
  readonly outcome: 'refused';
  readonly target: { readonly type: 'capability'; readonly id: string };
  readonly error: string;
  readonly reason: string;
  readonly summary: string;
}

/** The gate's answer: allowed, with the member to hand on, or refused with what to tell the caller. */
export type MemberGateAnswer =
  | { readonly allowed: true; readonly member: GateMember }
  | { readonly allowed: false; readonly refusal: typeof NOT_ALLOWED_IN_SPACE };

/**
 * The capability door's caller (§6.2), from a capability context's own facts, the
 * way the rooms' `callerAuthor` builds it. An inactive identity is a token that
 * cannot be verified. The agent's id is `null` here: the rooms fill it from their
 * author row, the gate does not, and it never decides (DOR-5316).
 *
 * @param facts - The context's caller facts.
 */
export function capabilityCaller(facts: CapabilityCallerFacts): MemberCaller {
  const live = facts.identity !== undefined && !facts.identity.inactive ? facts.identity : null;
  return {
    door: 'capability',
    ...(live
      ? {
          agent: {
            agentId: null,
            roomsHandle: { agentPath: live.agentPath, displayName: live.displayName },
          },
        }
      : {}),
    agentTokenPresented: facts.identity !== undefined || facts.agentIdentityPresented === true,
    ...(facts.sessionId !== undefined ? { chatSessionId: facts.sessionId } : {}),
    ...(facts.userId !== undefined
      ? { account: { userId: facts.userId, browserSession: false } }
      : {}),
  };
}

/** Observe reads; act and destructive write (the architect's ruling for G5). */
function accessOf(tier: CapabilityTier): 'read' | 'write' {
  return tier === 'observe' ? 'read' : 'write';
}

/**
 * Every area this call touches: its own and every area its input names, once each,
 * or `[null]` for an action with no area. An input whose areas cannot be read counts
 * as touching Permissions, as the permission gate does, so a throw never narrows.
 */
function areasOf(action: GatedAction, parsed: unknown): readonly (PermissionAreaId | null)[] {
  const areas = new Set<PermissionAreaId>();
  if (action.area !== null) areas.add(action.area);
  if (action.areasForInput) {
    try {
      for (const area of action.areasForInput(parsed)) areas.add(area);
    } catch {
      areas.add('permissions');
    }
  }
  return areas.size > 0 ? [...areas] : [null];
}

/**
 * The member gate (§7.1): one call per action, after the input is parsed and before
 * anything a refused caller could learn from. It asks the directory once for the
 * caller's member, then `mayMember` once per area, and allows only if every area
 * allows. A refusal writes one audit line through `record`.
 *
 * The caller skips it on an agent computer (§5.3); the gate never reads the role.
 *
 * @param action - What is asked, at its fixed tier and areas.
 * @param parsed - The parsed input, for the areas it names.
 * @param caller - The server-made caller (`capabilityCaller`, or the hand-route helper's).
 * @param space - The space the call acts in, from the one builder.
 * @param record - Writes the refusal's audit line (the audit trail's `recordAudit`).
 * @param directory - The directory to ask; the port's slot by default.
 */
export function memberGate(
  action: GatedAction,
  parsed: unknown,
  caller: MemberCaller,
  space: SpaceInCall,
  record: (line: MemberGateRefusalLine) => void,
  directory: MemberDirectory = memberDirectory()
): MemberGateAnswer {
  const answer = directory.memberOf(caller, space, accessOf(action.tier));
  const member = 'notAMember' in answer ? 'not-a-member' : answer;
  const areas = areasOf(action, parsed);
  for (const area of areas) {
    const verdict = mayMember(member, { capabilityId: action.id, tier: action.tier, area }, space);
    if (!verdict.allowed) {
      record(refusalLine(action, areas, space, verdict));
      return { allowed: false, refusal: NOT_ALLOWED_IN_SPACE };
    }
  }
  return { allowed: true, member: member === 'not-a-member' ? 'outside' : member };
}

/** What a list reads of one action it may show: its id, its fixed tier and its declared area. */
export type ListedAction = Pick<GatedAction, 'id' | 'tier' | 'area'>;

/**
 * What a member is shown (§7.4): whether one action may appear in this caller's
 * lists. The same predicate as {@link memberGate}, at the action's fixed tier and
 * its declared area only, since the call itself is checked again with every area it
 * touches. So a list and a call share the access rule, the caller and the directory
 * ask, and never disagree about an action whose input names no other area.
 *
 * Built once per list: the directory is asked at most once per access (read for
 * observe, write for act and destructive), when an action first needs it, and the
 * answer is never kept past the list. It writes no audit line: leaving an action out
 * of a list is not a refusal. A space that cannot be resolved shows nothing, as the
 * gate refuses every call in it. Callers skip it on an agent computer (§5.3).
 *
 * @param caller - The server-made caller, as the gate is handed it.
 * @param space - The space the list is for, from the one builder; `null` shows nothing.
 * @param directory - The directory to ask; the port's slot by default.
 */
export function memberSees(
  caller: MemberCaller,
  space: SpaceInCall | null,
  directory: MemberDirectory = memberDirectory()
): (action: ListedAction) => boolean {
  if (space === null) return () => false;
  const asked = new Map<'read' | 'write', Member | 'not-a-member'>();
  const memberAt = (access: 'read' | 'write'): Member | 'not-a-member' => {
    let member = asked.get(access);
    if (member === undefined) {
      const answer = directory.memberOf(caller, space, access);
      member = 'notAMember' in answer ? 'not-a-member' : answer;
      asked.set(access, member);
    }
    return member;
  };
  return (action) =>
    mayMember(
      memberAt(accessOf(action.tier)),
      { capabilityId: action.id, tier: action.tier, area: action.area },
      space
    ).allowed;
}

/** The refusal's audit line: the capability, the tier, the areas, the space and the reason. */
function refusalLine(
  action: GatedAction,
  areas: readonly (PermissionAreaId | null)[],
  space: SpaceInCall,
  verdict: Extract<MemberVerdict, { allowed: false }>
): MemberGateRefusalLine {
  const where = space.private ? 'a private space' : (space.ref ?? 'a space with no reference');
  const named = areas.map((area) => area ?? 'no area').join(', ');
  return {
    action: action.id,
    operation: 'execute',
    outcome: 'refused',
    target: { type: 'capability', id: action.id },
    error: NOT_ALLOWED_IN_SPACE.code,
    reason: verdict.boundedBy
      ? `${verdict.reason} (bounded by ${verdict.boundedBy})`
      : verdict.reason,
    summary: `Refused ${action.id} in ${where}: tier ${action.tier}, areas ${named}`,
  };
}

/** What `memberMay` reads of a handler's context: the member the gate handed on, and the caller facts. */
export interface MemberMayContext {
  /** The member the gate handed on; absent where the gate did not run, which refuses. */
  readonly member?: GateMember;
  /** The space the call acts in; absent (a call the registry did not build) refuses. */
  readonly space?: SpaceInCall;
  /** The signed-in account the session gate proved. */
  readonly userId?: string;
  /** The verified agent identity, when an agent calls. */
  readonly identity?: unknown;
  /** The request's facts: `accountOwner` is today's "the owner, in person" (`lib/caller-authority.ts`). */
  readonly request?: { readonly accountOwner?: boolean };
}

/** The row a named action is asked at: every row of one name agrees on area, tier, person and rule. */
function rowOf(name: NamedActionName): NamedActionRow {
  const row = NAMED_ACTIONS.find((candidate) => candidate.name === name);
  if (!row) throw new Error(`memberMay: no named action "${name}" in §8.5's table.`);
  return row;
}

/**
 * A named action as a pending hand route's action (§7.5): the name as its id, at the
 * row's tier and area, so the route's gate asks the directory where `memberMay` asks.
 *
 * @param name - The named action the route asks.
 */
export function namedRouteAction(name: NamedActionName): GatedAction {
  const { tier, area } = rowOf(name);
  return { id: name, tier, area };
}

/**
 * Whether the caller may do a named action (§7.2, §8.5): the site's caller rule,
 * then `mayMember` at the action's area and tier, then, where the action needs a
 * person, that the member is a person. `mayMember` never reads a member's kind;
 * this is the one place that does. A moved site gets yes or no and answers as today.
 *
 * The receipts rule asks the directory whether login is on, for a caller with no
 * signed-in account, at its own moment, as the gate's directory reads it at its own:
 * the fact is never put on a handler's context, so no handler can branch on it.
 *
 * @param context - The handler's context, with the member the gate handed on.
 * @param name - The named action the site asks.
 * @param directory - The directory to ask; the port's slot by default.
 */
export function memberMay(
  context: MemberMayContext,
  name: NamedActionName,
  directory: MemberDirectory = memberDirectory()
): boolean {
  const row = rowOf(name);
  const { member, space } = context;
  if (member === undefined || space === undefined) return false;
  switch (row.rule) {
    case 'ladder':
      // A caller the ladder made no member of is refused, as anyone but the owner is today.
      if (member === 'outside') return false;
      break;
    case 'account':
      // With no signed-in account the call passes as today.
      if (context.userId === undefined) return true;
      if (member === 'outside') return false;
      break;
    case 'in-person':
      if (context.request?.accountOwner !== true || context.identity !== undefined) return false;
      if (member === 'outside') return false;
      break;
    case 'receipts':
      // A signed-in account must be the Owner member whatever the login setting: the
      // ownerless receipts are the Owner member's, not login off's. With no account, login
      // off is the operator and sees all; login on refuses.
      if (context.userId === undefined) return !directory.loginOn(space);
      if (member === 'outside') return false;
      break;
  }
  const verdict = mayMember(member, { capabilityId: name, tier: row.tier, area: row.area }, space);
  if (!verdict.allowed) return false;
  return !row.person || member.kind === 'person';
}
