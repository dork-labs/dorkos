/**
 * Tier enforcement at the capability choke points (spec `agent-trust` §3.2).
 *
 * Every capability declares a permission tier. Until now that tier was inert
 * metadata: it shaped MCP annotation hints and nothing else. This module turns it
 * into a gate.
 *
 * ## Where the gate runs, and why it moved (DOR-467)
 *
 * {@link enforceCapabilityTier} is called from INSIDE `registry.invoke`, so every
 * surface that reaches a capability through the registry is gated by
 * construction. It used to be called by each transport adapter instead, which
 * made a surface gated exactly as long as somebody remembered to gate it. One did
 * not: the legacy marketplace routes performed an uninstall with no tier check,
 * and `dorkos uninstall` — the verb the seeded skill pack taught every agent —
 * rode them. The path agents were taught was the path around the gate.
 *
 * A caller that owns its own effect (that route, still) reaches the same gate
 * through {@link authorizeCapability}, whose importers are pinned by a source
 * scan so a second one cannot appear unnoticed. The only way past the gate is a
 * {@link TrustedCaller}, which no wire payload can mint (`trusted-caller.ts`).
 *
 * ## What each tier means once enforced
 *
 * - `observe` — passes. Reading is free.
 * - `act` — passes, and the invocation is recorded in the Activity feed by the
 *   attribution observer at the registry's choke point. Nothing extra is emitted
 *   here, so an allowed call produces exactly one audit record, not two.
 * - `destructive` — requires an approval a person granted, bound to this exact
 *   capability AND this exact input. Without one the call does not run: the caller
 *   gets a structured {@link ApprovalRequiredPayload} carrying a fresh pending
 *   approval and instructions for retrying.
 *
 * What an agent may do beyond its tier is its PERMISSION (below), not a limit
 * carried on its identity: the per-agent tier ceiling was retired in spec
 * `agent-permissions` (phase 3), and an agent that used to be capped at
 * `observe` now has every permission area Blocked instead.
 *
 * ## The TIER decides whether to gate. Identity only names the caller.
 *
 * A caller that presents no {@link AgentIdentity} is still gated. This is the
 * load-bearing asymmetry in the whole module, so it is worth stating why:
 *
 * The adversary this feature exists to stop is a prompt-injected or misaligned
 * agent that has shell access. Keying the gate on identity PRESENCE would hand
 * that agent a bypass needing strictly less capability than the honest path —
 * `env -u DORKOS_AGENT_TOKEN dorkos call marketplace.uninstall …`, or a bare
 * `curl`, since the CLI only attaches `X-DorkOS-Agent` when the token is in its
 * env and the session gate is a pass-through in the default local posture. The
 * destructive operation would run, unapproved and unattributed.
 *
 * Spec §3.1's "absent identity = today's behavior" resolution is about
 * ATTRIBUTION, and its stated rationale was not breaking external MCP clients or
 * human CLI use. Those are `observe` and `act` calls, which this module lets
 * straight through. Only `destructive` stops — and spec §Security is explicit
 * that a modified client or skill must not be able to bypass enforcement.
 *
 * So identity, when present, does exactly two things: it selects the agent's own
 * permission settings (an unidentified caller is decided on the install's
 * defaults, spec `agent-permissions` D11), and it names the caller on the
 * approval card. Its absence costs the caller nothing except a name — the
 * approval is still required, and the card says an unidentified caller asked.
 * The residual that leaves (an agent set stricter than the defaults that strips
 * its own token) is stated in `permission-enforcement.ts`.
 *
 * ## A revoked identity reaches nothing above reading
 *
 * Revocation means "this agent no longer acts as itself". Every permission area
 * resolves Blocked for a turned-off identity (`permission-enforcement.ts`), and a
 * REVOKED one is also refused every `act` and `destructive` action, not
 * approvable: it keeps reading, which every caller may, and nothing more. An
 * expired token keeps the tier behaviour of an action with no area (it is a
 * session that ran long, not an off switch).

 * ## Permissions decide whether a call asks (spec `agent-permissions` D6)
 *
 * An action that declares a permission area is also decided by the permission
 * the caller resolves to, read fresh on every call (`permission-enforcement.ts`):
 * Allowed runs, Ask raises the approval card (for `act` as well as
 * `destructive`), and Blocked refuses. "Always allow" on a card is an
 * action-level Allowed written onto the agent's own settings by the grant route,
 * so the gate needs no second lookup to honor it: the next call simply resolves
 * Allowed.
 *
 * ## Asking past Blocked (spec `agent-permissions` D8)
 *
 * A direct call to a Blocked action is refused and mints nothing: its message
 * names the `request_permission` tool. That tool re-invokes the action with
 * {@link TierEnforcementRequest.blockedRequest} set, and only then does a Blocked
 * permission mint an approval, bound like every other approval to this exact
 * action and this exact input, and rate-limited from the approvals store
 * (`ApprovalService.blockedRequestLimit`) before anything is minted. A granted
 * token is honored for a Blocked action only on that same path, so an agent
 * cannot spend one by calling the hidden action directly.
 *
 * ## Fail closed
 *
 * The gate is initialized once at boot with the approval service
 * ({@link initCapabilityTierGate}). If it was never initialized, an identified
 * agent's destructive call is REFUSED rather than allowed: with no approval
 * service there is nobody to ask, and silently running the operation would turn a
 * wiring mistake into an unreviewed destructive action.
 *
 * @module services/core/capabilities/tier-enforcement
 */

import type { ApprovalRequiredPayload } from './approval-required-payload.js';
import type {
  ApprovalOrigin,
  ApprovalServiceAction,
  ApprovalSubject,
} from '@dorkos/shared/approval-schemas';
import type { TierDeniedPayload, TierDeniedReason } from '@dorkos/shared/tools-port';

import { isTrustedCaller } from './trusted-caller.js';
import { nobodyToAskMessage, turnHasNobodyToAsk } from '../turn-power/full-autonomy.js';
import {
  markReasonOf,
  recordMarkCard,
  recordMarkRefused,
  turnReadOutsideWords,
} from '../turn-power/mark-record/card-reason.js';
import { withOutsideWordsNote } from '../approvals/notes/outside-words.js';
import { cardNotesOutsideWords, markGateOf } from './marked-turn-holds.js';
import { BLOCKED_LIMIT_REASON, blockedLimitMessage } from './blocked-limit-message.js';
import {
  blockedPermissionMessage,
  callRaisesPermissions,
  approvableBlock,
  resolveCallPermission,
  type CallPermission,
} from './permission-enforcement.js';
// Type-only, so the value-level dependency stays one-directional: `registry.ts`
// imports the gate, never the reverse.
import type { CapabilityDefinition } from './capability-definition.js';
import type { CapabilityInvocationContext, CapabilityRegistry } from './registry.js';
import type { AgentIdentity } from '../agent-identity/agent-identity-service.js';
import {
  hashApprovalInput,
  type ApprovalConsumeResult,
  type ApprovalConnectorAuthority,
  type ApprovalRequestingSession,
  type ApprovalService,
  type ApprovalTicket,
  type BlockedRequestLimit,
  describeRemainingArguments,
  type SubjectBinding,
} from '../approvals/index.js';
import { noteConfigPatchCard } from '../approvals/model/front-door-cards.js';
import { logger } from '../../../lib/logger.js';
import {
  APPROVAL_TOKEN_ARGUMENT,
  APPROVAL_TOKEN_HEADER,
  approvalMessage,
  approvalDeclineMessage,
  mismatchNote,
  needsApprovalClause,
  retryGuidance,
  REVOKED_ACCESS_MESSAGE,
} from './approval-wording.js';
import { heldPermission, type SpendAsk } from './spend-permission.js';
import {
  askerOf,
  describeGatedAttempt,
  detailFor,
} from './approval-card/gated-attempt-sentence.js';
import { approvalBindingInput, gateViewOf, type GateView } from './declarations/gate-action.js';
import { boundKeyOf, type BoundCaller } from './context/bound-caller.js';
import type {
  AuthorizeDecision,
  CapabilityBatch,
  FreshAskReason,
  GatedAction,
  GrantedApproval,
  TierEnforcementAttempt,
  TierEnforcementDecision,
} from './approval-card/tier-decision.js';

export { describeGatedAttempt };
export type * from './approval-card/tier-decision.js';

/** Where a retry carries its approval token, per surface. */
export type ApprovalRetryChannel = 'mcp-argument' | 'http-header';

/** Where a retry carries its token (`approval-wording.ts`), re-exported for every surface. */
export { APPROVAL_TOKEN_ARGUMENT, APPROVAL_TOKEN_HEADER };
export { splitApprovalToken } from './approval-wording.js';

/**
 * The fresh-ask reasons as a lookup, exhaustive by construction: `Record` over
 * the union means adding a member to {@link FreshAskReason} without adding it
 * here is a type error, and adding one that is not in the union is too.
 */
const FRESH_ASK_REASONS: Record<FreshAskReason, true> = {
  no_approval: true,
  expired: true,
  already_used: true,
  wrong_action: true,
  unknown_token: true,
};

/**
 * Whether this refusal carries a FRESH approval — one the gate just minted, that
 * nobody has been shown yet.
 *
 * The in-session hold's discriminator (DOR-987). It used to test
 * `reason === 'no_approval'`, which held only the very first ask and silently
 * dropped the four token-failure paths (`expired`, `already_used`,
 * `wrong_action`, `unknown_token`) — each of which mints a brand-new approval
 * exactly like the first, and each of which therefore produced a dashboard card
 * with no inline card and no hold.
 *
 * @param payload - The gate's `approval_required` payload.
 * @returns True when the payload's approval was just minted for this call.
 */
export function isFreshApprovalAsk(payload: ApprovalRequiredPayload): boolean {
  return Object.hasOwn(FRESH_ASK_REASONS, payload.reason);
}

/**
 * The result a gated caller receives instead of the capability's output.
 *
 * Deliberately the same shape family as the marketplace's long-standing
 * `requires_confirmation` payload (`services/marketplace-mcp/tool-install.ts`) —
 * a `status` discriminator, a token to retry with, and a `message` written for the
 * model — so an agent that already knows that dance needs no new instructions.
 * Everything a model needs to proceed is in the payload: what is gated, the id a
 * person will decide, and exactly how to retry.
 */
export type { ApprovalRequiredPayload } from './approval-required-payload.js';

/** Everything the gate needs to decide one invocation. */
export interface TierEnforcementRequest {
  /** The capability or hand-registered MCP tool about to be invoked. */
  action: GatedAction;
  /**
   * The PARSED input that will execute — not the raw request body.
   *
   * The approval binds to a hash of this value, so hashing anything other than
   * what actually runs would make the binding meaningless.
   */
  input: unknown;
  /** The calling agent, when the surface resolved one. */
  identity?: AgentIdentity;
  /**
   * The permission that applies to this call, from {@link resolveCallPermission},
   * or `null` when the action has no area and its tier alone decides.
   *
   * REQUIRED, so each of the three callers resolves it (fresh, per call) before
   * reaching the gate: a caller that forgets does not compile.
   */
  permission: CallPermission | null;
  /** The approval token the caller presented, when it presented one. */
  approvalToken?: string;
  /** Which channel a retry should carry its token on, for the instructions. */
  retryChannel: ApprovalRetryChannel;
  /**
   * Whether the caller is attached to a live DorkOS session, and can therefore
   * reach the UI tools to put the approval in front of the operator (DOR-1570).
   *
   * Only affects the WORDING of the retry instructions — never whether the gate
   * asks, or what it binds to. Set by the in-session server's entry point and by
   * nothing else: the external `/mcp` server has no session, so
   * `control_ui` is not registered there and naming it would be an instruction
   * that can only fail. Defaults to false, which is the surface-agnostic
   * wording.
   */
  interactive?: boolean;
  /** Authenticated connector scope bound to any approval request or retry. */
  connectorAuthority?: ApprovalConnectorAuthority;
  /**
   * What this call would change, described from the state it would change
   * (`CapabilityDefinition.describeApprovalChange`, DOR-2328). Shown as the
   * card's detail, and bound into the approval with the input, so a grant for
   * one description does not fit a retry whose description differs.
   */
  change?: string;
  /**
   * Set only by `permissions.request_access` (`request_permission`): the agent is
   * deliberately asking past a Blocked permission, and this is the reason it
   * gave (spec `agent-permissions` D8). With it, a Blocked permission mints a
   * rate-limited approval bound to this exact call instead of refusing, and a
   * granted token for that approval is honored. Never read off the wire: only
   * the request tool's handler sets it, on its own re-invocation.
   */
  blockedRequest?: { reason: string };
  /**
   * The thing this call would act on, already named (DOR-1929).
   *
   * Resolved by the caller because resolution is async and this gate is not —
   * see `approvals/approval-subject.ts`. Absent means "could not be named", and
   * every consequence of that is the card reading exactly as it did before.
   */
  subject?: ApprovalSubject;
  /**
   * What the approval is bound to about its subject, for an action that names
   * its own (`describeApprovalSubject`, DOR-5626): the agent's id and real
   * folder, so a yes for one agent does not fit a call that reaches another.
   */
  subjectBinding?: SubjectBinding;
  /** Who the approval is bound to beside the call, when anyone (`context/bound-caller.ts`). */
  boundCaller?: BoundCaller;
  /**
   * What a connected-app action would do — its app, account, action and
   * arguments in words (DOR-2504). Built by the connector preflight from the
   * stored records it checked, so nothing in it is the caller's to choose
   * except the argument values. With it, the card and the summary name the
   * action instead of two ids.
   */
  serviceAction?: ApprovalServiceAction;
  /**
   * Why a paid run asks, set by the registry only when the spend limit keeps
   * this call to a card (DOR-4447), and whether it is the only reason. It
   * changes the WORDING of a fresh ask's message, so the agent can say the
   * action costs money and, when it is the only reason, what the person can
   * change. Never whether the gate asks, what it binds to, or what the card
   * records.
   */
  spendAsk?: SpendAsk;
  /**
   * Which surface this request arrived over, recorded only so an UNATTRIBUTED
   * card can say the true thing DorkOS knows about it.
   *
   * Never consulted by any decision here. It changes no permission, no binding and
   * no outcome — a request's origin is not evidence of anything, and treating it
   * as evidence is exactly how "it came from a session" would become a
   * privilege a caller could claim by choosing a surface.
   */
  origin?: ApprovalOrigin;
  /**
   * The session this call came from, recorded on any approval this gate mints so
   * a verdict answered after the in-session hold gave up can still reach it
   * (spec `approval-verdict-delivery`).
   *
   * A DELIVERY ADDRESS and never an authorization fact — nothing here or
   * downstream reads it to decide anything, for exactly the reason
   * {@link origin} gives. Absent on every sessionless surface (the external
   * `/mcp` server, HTTP, the introspection stub), which is precisely the set
   * with nowhere to deliver to.
   */
  requestingSession?: ApprovalRequestingSession;
  /**
   * The computer record's `dork:host:` reference, when the call came from an
   * agent computer with a proof the home minted (DOR-5711). Recorded on any
   * approval this gate mints so its card can name the computer; like
   * {@link origin}, never consulted by any decision here.
   */
  requestedVia?: string;
}

/** What {@link initCapabilityTierGate} wires the gate to at boot. */
export interface CapabilityTierGateOptions {
  /** The approval primitive destructive calls are gated on. */
  approvals: ApprovalService;
  /**
   * Called for every attempt the gate did NOT allow, so refused and pending
   * attempts are audited, not just successful invocations. Must never throw; the
   * gate swallows anything it does.
   */
  onAttempt?: (attempt: TierEnforcementAttempt) => void;
}

/** Boot-wired gate state. See the module TSDoc on failing closed. */
let gate: CapabilityTierGateOptions | undefined;

/**
 * Wire tier enforcement to the approval primitive. Called once at boot, before
 * the server accepts connections.
 *
 * Not before the routers are mounted: `index.ts` mounts `/mcp` and every
 * `/api/*` router well before it calls this. What matters is that `app.listen`
 * comes after, so no request can reach an unwired gate. Stating it as "before
 * anything is mounted" would be false and would invite someone to rely on an
 * ordering the boot sequence does not provide.
 *
 * The approval service itself stays injected (there is deliberately no singleton
 * in `services/core/approvals`); this seam exists because the two MCP adapters are
 * built deep inside per-request and per-session factories that carry no path for
 * one more service handle.
 *
 * @param options - The approval service and the audit hook.
 */
export function initCapabilityTierGate(options: CapabilityTierGateOptions): void {
  gate = options;
}

/**
 * Drop the wired gate. Test-only seam, mirroring `resetAgentIdentityService`.
 */
export function resetCapabilityTierGate(): void {
  gate = undefined;
}

/** Report a gated attempt to the audit hook without ever failing the call. */
function audit(attempt: TierEnforcementAttempt): void {
  try {
    gate?.onAttempt?.(attempt);
  } catch {
    // An audit failure must not change what the caller is told.
  }
}

/** Build the refusal payload for an action the caller may never reach. */
function denied(
  action: GatedAction,
  reason: TierDeniedReason,
  message: string,
  extra: { approvable: boolean; approvalId?: string }
): TierDeniedPayload {
  return {
    status: 'denied',
    capabilityId: action.id,
    capabilityTitle: action.title,
    tier: action.tier,
    reason,
    approvable: extra.approvable,
    message,
    ...(extra.approvalId ? { approvalId: extra.approvalId } : {}),
  };
}

/**
 * Whether the agent asked past a Blocked permission on purpose, through `request_permission`
 * (spec `agent-permissions` D8), in a way a person can be asked about: only by an agent DorkOS
 * can name, because the rate limits and any later Always allow key on its path. A revoked or
 * expired identity, or settings nobody could read, are never approvable, so they get no card
 * whichever way they arrive. A Full chat's keeper refusal is not approvable either (DOR-3417,
 * `approvableBlock`).
 */
function asksPastBlocked(request: TierEnforcementRequest): boolean {
  const { permission, blockedRequest, identity } = request;
  return (
    approvableBlock(permission) &&
    blockedRequest !== undefined &&
    identity !== undefined &&
    !identity.inactive
  );
}

/**
 * Where a call stands before anyone is asked: refused (`blocked`, `revoked`), let through (`runs`,
 * or `allowed` by a permission), or waiting on a person (`asks`).
 */
type GateStanding = 'blocked' | 'revoked' | 'runs' | 'allowed' | 'asks';

/**
 * Where one call stands. The one place that says whether a call would ask: the gate acts on it,
 * and {@link authorizeCapabilityBatch} reads it before it builds a card.
 *
 * @param request - The call, with its permission resolved.
 */
function standingOf(request: TierEnforcementRequest): GateStanding {
  const { action, permission, identity } = request;
  const blockedAsk = asksPastBlocked(request);
  // Blocked refuses every tier, reads included: a person turned the area (or the
  // action) off for this caller. A direct call mints nothing, whatever it
  // presents, even a token: its message names the request tool instead.
  // Checked before the read below for exactly that reason.
  if (permission?.state === 'blocked' && !blockedAsk) return 'blocked';
  // Reading is free, and Ask lets reads through too: only a call that changes
  // something raises a card. A blocked read the agent asked for goes on to the
  // card like anything else it asked for.
  if (action.tier === 'observe' && !blockedAsk) return 'runs';
  // A revoked identity reaches nothing above reading, whatever the permission
  // says. Not approvable: a person gives the agent its access back, nobody
  // approves past a revocation.
  if (identity?.inactive === 'revoked') return 'revoked';
  if (permission?.state === 'allowed') return 'allowed';
  // Ask on an `act` call raises a card, like a destructive one always does.
  // `act` with no area, or with an area that is not Ask, is allowed and audited —
  // by the attribution observer on invoke, so exactly one Activity record
  // describes the call.
  if (action.tier === 'act' && permission?.state !== 'ask' && !blockedAsk) return 'runs';
  return 'asks';
}

/**
 * Enforce an action's permission tier for one invocation.
 *
 * Its callers are pinned by `__tests__/gate-bypass-scan.test.ts`: `registry.invoke`
 * (every capability, every DorkOS tool among them since C9b), and
 * {@link authorizeCapability} and {@link authorizeCapabilityBatch} (a caller that
 * owns its own effect). Each passes the
 * input that will actually execute. Proceed only on `allowed`; otherwise return
 * the decision's payload to the caller verbatim.
 *
 * @param request - The action, the parsed input, the calling identity, and
 *   any approval token presented.
 * @returns What the gate decided.
 */
export function enforceCapabilityTier(request: TierEnforcementRequest): TierEnforcementDecision {
  const {
    action,
    identity,
    approvalToken,
    input,
    retryChannel,
    interactive = false,
    connectorAuthority,
    change,
    blockedRequest,
    subject,
    subjectBinding,
    boundCaller,
    serviceAction,
    origin,
    requestingSession,
    permission,
  } = request;

  // The TIER decides whether to gate — never whether the caller identified
  // itself. Anything else is a bypass an agent with shell access can reach by
  // dropping its own token (see the module TSDoc).
  const tier = action.tier;

  /**
   * Attribution for the audit trail, omitted rather than nulled when anonymous,
   * plus the permission the call resolved to when the action has an area.
   */
  const attributed = {
    ...(identity ? { identity } : {}),
    ...(permission ? { permission: { state: permission.state, source: permission.source } } : {}),
  };

  const blockedAsk = asksPastBlocked(request);
  const standing = standingOf(request);

  if (standing === 'blocked' && permission) {
    const payload = denied(action, 'permission_blocked', blockedPermissionMessage(permission), {
      approvable: approvableBlock(permission),
    });
    audit({ action, ...attributed, decision: { outcome: 'denied', payload } });
    return { outcome: 'denied', payload };
  }

  if (standing === 'revoked') {
    const payload = denied(action, 'permission_blocked', REVOKED_ACCESS_MESSAGE, {
      approvable: false,
    });
    audit({ action, ...attributed, decision: { outcome: 'denied', payload } });
    return { outcome: 'denied', payload };
  }

  // Allowed runs. An `act` call is audited by the attribution observer on
  // invoke, like any other allowed call. A `destructive` call resolves Allowed
  // from an action-level setting, or from an area-level one when the action
  // runs no third-party code (the resolver keeps an area-level Allowed at Ask
  // for those, ADR `261006-225605`), and it gets one Activity line saying no
  // card was shown: a stretch in which DorkOS goes quiet must not also be one
  // in which it goes blind.
  if (standing === 'allowed' && permission) {
    const approval: GrantedApproval = { via: 'permission', source: permission.source };
    if (tier === 'destructive') {
      audit({ action, ...attributed, decision: { outcome: 'allowed', approval } });
    }
    return { outcome: 'allowed', approval };
  }

  if (standing === 'runs') return { outcome: 'allowed' };

  /**
   * Refuse a call the gate cannot honestly process, and audit the refusal. Used
   * for a gate wired to nobody, an unbindable input, a failing approval store,
   * and a turn nobody is watching.
   */
  const refuse = (reason: TierDeniedReason, message: string): TierEnforcementDecision => {
    const payload = denied(action, reason, message, { approvable: false });
    audit({ action, ...attributed, decision: { outcome: 'denied', payload } });
    return { outcome: 'denied', payload };
  };

  if (!gate) {
    return refuse(
      'enforcement_unavailable',
      `"${action.title}" ${needsApprovalClause(tier, action.id)} and DorkOS cannot ask anyone to approve it right now, so it was refused.`
    );
  }

  // An input that cannot be canonicalized without losing information cannot be
  // bound, and an approval whose hash ignores part of the action is worse than no
  // approval at all — so refuse instead of asking about something inexact.
  let binding: {
    capabilityId: string;
    inputHash: string;
    authorityBindingDigest?: string;
  };
  try {
    binding = {
      capabilityId: action.id,
      // A described change is part of what is approved: the same input against
      // different state is a different change, and must not spend this token.
      inputHash: hashApprovalInput(
        approvalBindingInput(action, input, change, subjectBinding, boundCaller?.key)
      ),
      ...(connectorAuthority ? { authorityBindingDigest: connectorAuthority.digest } : {}),
    };
  } catch (err) {
    logger.error('[capabilities] destructive input could not be bound to an approval', {
      capabilityId: action.id,
      err: err instanceof Error ? err.message : String(err),
    });
    return refuse(
      'input_not_bindable',
      `"${action.title}" ${needsApprovalClause(tier, action.id)}, and DorkOS cannot describe this exact call well enough ` +
        `to ask anyone about it, so it was refused.`
    );
  }

  const { who, requestedBy } = askerOf(identity, boundCaller);

  /**
   * Audit a destructive attempt the approval store itself could not process.
   *
   * The throw propagates (the caller's surface turns it into a 500 and the
   * action does not run), but the attempt must not vanish: "the database was
   * down while an agent reached for something irreversible" is exactly the line an
   * operator needs, and it used to be lost because the throw jumped past `audit`.
   */
  const auditStoreFailure = (): void => {
    const payload = denied(
      action,
      'enforcement_unavailable',
      `"${action.title}" ${needsApprovalClause(tier, action.id)} and DorkOS could not record an approval request for it, so it was refused.`,
      { approvable: false }
    );
    audit({ action, ...attributed, decision: { outcome: 'denied', payload } });
  };

  /**
   * Record a fresh request for THIS action and tell the caller how to retry.
   *
   * Typed to {@link FreshAskReason}, not the wider reason union: everything that
   * reaches here mints a NEW approval, and `isFreshApprovalAsk` promises exactly
   * that to the in-session hold. `awaiting_decision` echoes an existing approval
   * and is built inline below, so the compiler now keeps the two apart.
   */
  // A card the turn's mark raised, recorded with the reads that caused it (spec `fewer-asks` §5.2).
  const markTurn = {
    sessionId: requestingSession?.sessionId,
    sessionIds: [requestingSession?.sessionId, connectorAuthority?.sessionId],
    agentPath: identity?.agentPath,
  };
  const markCaused =
    permission?.forOutsideWords === true || serviceAction?.keptCardBecause === 'outside-words';
  const ask = (reason: FreshAskReason, note?: string): TierEnforcementDecision => {
    // A turn nobody is watching (a scheduled run, an automatic carry-over) fails
    // at once with a reason instead of raising a card nobody can answer (DOR-3394).
    if (turnHasNobodyToAsk(requestingSession?.sessionId)) {
      if (markCaused) recordMarkRefused(markTurn, action.id, 'unattended');
      return refuse('enforcement_unavailable', nobodyToAskMessage(action.title, permission));
    }
    // A request past Blocked is rate-limited from the approvals store BEFORE
    // anything is minted, so a looping agent gets one card, never a stack of
    // them, and a restart cannot reset the count (spec `agent-permissions` D8).
    if (blockedAsk && permission) {
      let limit: BlockedRequestLimit | undefined;
      try {
        limit = gate!.approvals.blockedRequestLimit({
          agentPath: identity!.agentPath,
          area: permission.area,
          capabilityId: action.id,
        });
      } catch (err) {
        auditStoreFailure();
        throw err;
      }
      if (limit) {
        const payload = denied(
          action,
          BLOCKED_LIMIT_REASON[limit.limit],
          blockedLimitMessage(limit, permission.area),
          { approvable: false, ...('approvalId' in limit ? { approvalId: limit.approvalId } : {}) }
        );
        audit({ action, ...attributed, decision: { outcome: 'denied', payload } });
        if (markCaused) recordMarkRefused(markTurn, action.id, 'card-limit');
        return { outcome: 'denied', payload };
      }
    }
    let ticket: ApprovalTicket;
    try {
      const detail = change ?? detailFor(action, input);
      const remaining = subject ? describeRemainingArguments(action, input) : undefined;
      ticket = gate!.approvals.request({
        ...binding,
        summary: withOutsideWordsNote(
          describeGatedAttempt(action, input, who, subject, serviceAction, markTurn.sessionId),
          cardNotesOutsideWords(action.id) &&
            turnReadOutsideWords(requestingSession?.sessionId, identity?.agentPath)
        ),
        ...(detail !== undefined ? { detail } : {}),
        ...(requestedBy ? { requestedBy } : {}),
        ...(subject ? { subject } : {}),
        ...(remaining !== undefined ? { otherArguments: remaining } : {}),
        ...(serviceAction ? { serviceAction } : {}),
        // Recorded only when nothing named the caller, because that is the only
        // case it says anything a person does not already have.
        ...(!requestedBy && origin ? { origin } : {}),
        ...(connectorAuthority ? { connectorAuthority } : {}),
        // The raw path alongside the display label, because an Always allow
        // writes onto the agent and the blocked-request limits count per agent,
        // and a label is not a key. An anonymous caller records none, which is
        // what keeps Always allow off its card.
        ...(identity ? { requestedByPath: identity.agentPath } : {}),
        // The area the gate decided on, so the card and the grant route read
        // the same answer to "may this be allowed always?".
        area: permission?.area ?? null,
        ...(blockedAsk && blockedRequest ? { blockedRequest } : {}),
        ...(callRaisesPermissions(action, input) ? { raisesPermissions: true } : {}),
        // Why it asks, for a card the mark raised (spec `fewer-asks` §8.4). A connector call that
        // came with its principal alone names its chat there.
        ...(markCaused ? { markReason: markReasonOf(markTurn, markGateOf(request)) } : {}),
        // Where to tell the answer, when the surface had a session at all. Not
        // read by any decision here — see the field's own docblock.
        ...(requestingSession ? { requestingSession } : {}),
        // Which agent computer asked, by its record; the card names it when shown.
        ...(request.requestedVia ? { requestedViaHostId: request.requestedVia } : {}),
      });
    } catch (err) {
      auditStoreFailure();
      throw err;
    }
    noteConfigPatchCard(ticket.approvalId, action.id, input);
    if (markCaused) recordMarkCard(markTurn, action.id, ticket.approvalId);
    const payload: ApprovalRequiredPayload = {
      status: 'approval_required',
      capabilityId: action.id,
      capabilityTitle: action.title,
      tier,
      approvalId: ticket.approvalId,
      requestCode: ticket.requestCode,
      approvalToken: ticket.token,
      expiresAt: ticket.expiresAt,
      reason,
      message: [
        approvalMessage(reason, action.title, tier, action.id, blockedAsk, request.spendAsk),
        note,
      ]
        .filter(Boolean)
        .join(' '),
      retry: retryGuidance(retryChannel, interactive),
    };
    audit({ action, ...attributed, decision: { outcome: 'approval_required', payload } });
    return { outcome: 'approval_required', payload };
  };

  if (!approvalToken) return ask('no_approval');

  let result: ApprovalConsumeResult;
  try {
    result = gate.approvals.consume(approvalToken, binding);
  } catch (err) {
    auditStoreFailure();
    throw err;
  }
  switch (result.outcome) {
    case 'granted':
      return {
        outcome: 'allowed',
        approval: {
          via: 'approval',
          approvalId: result.approvalId,
          ...(result.authorityBindingDigest
            ? { authorityBindingDigest: result.authorityBindingDigest }
            : {}),
          ...(result.decidedByUserId ? { decidedByUserId: result.decidedByUserId } : {}),
          // This call's own binding, which the token's hash just matched.
          ...(subjectBinding !== undefined ? { subjectBinding } : {}),
        },
      };

    case 'pending': {
      // Still undecided: echo the SAME approval back rather than stacking a
      // second card on the operator for one action.
      const payload: ApprovalRequiredPayload = {
        status: 'approval_required',
        capabilityId: action.id,
        capabilityTitle: action.title,
        tier,
        approvalId: result.approvalId,
        requestCode: result.requestCode,
        approvalToken,
        expiresAt: result.expiresAt,
        reason: 'awaiting_decision',
        message: approvalMessage('awaiting_decision', action.title, tier, action.id),
        retry: retryGuidance(retryChannel, interactive),
      };
      audit({ action, ...attributed, decision: { outcome: 'approval_required', payload } });
      return { outcome: 'approval_required', payload };
    }

    case 'incomplete':
    case 'denied': {
      const payload = denied(action, 'operator_denied', approvalDeclineMessage(result), {
        approvable: true,
        approvalId: result.approvalId,
      });
      audit({ action, ...attributed, decision: { outcome: 'denied', payload } });
      return { outcome: 'denied', payload };
    }

    case 'expired':
      return ask('expired');
    case 'consumed':
      return ask('already_used');
    case 'mismatched':
      return ask('wrong_action', mismatchNote(result.differs));
    case 'unknown':
      return ask('unknown_token');
  }
}

/**
 * The gate said no. Thrown by `registry.invoke` so a refusal cannot be mistaken
 * for a result, and caught by each surface to shape its own envelope.
 *
 * An exception rather than a union return value on purpose: `invoke` resolves to
 * a capability's plain output, and a surface that forgot to branch on a union
 * would hand a caller an `approval_required` payload dressed as the thing it
 * asked for. A throw is impossible to ignore by accident.
 */
export class CapabilityGateRefusal extends Error {
  /** Marks this class across module instances, so it can be duck-typed. */
  override readonly name = 'CapabilityGateRefusal';

  /**
   * Construct the refusal.
   *
   * @param decision - What the gate decided; carries the payload to return to
   *   the caller verbatim.
   */
  constructor(
    readonly decision: Extract<TierEnforcementDecision, { outcome: 'approval_required' | 'denied' }>
  ) {
    super(decision.payload.message);
  }
}

/**
 * Run the tier gate for a capability a caller is about to perform ITSELF.
 *
 * This is the one supported way to reach the gate without going through
 * `registry.invoke`, and it exists for exactly one shape of caller: one that
 * already owns the effect and its own response contract. A capability that answers
 * a person and an agent differently is that caller: an agent's call is decided here
 * as the older action it stands for (`caller-split/declaration.ts`).
 *
 * Every OTHER surface must use `registry.invoke`, which calls the same gate
 * internally. Importing this function is therefore a deliberate, reviewable act:
 * `__tests__/gate-bypass-scan.test.ts` fails when a module that is not on its
 * short allowlist starts calling it, so a new ungated agent-facing surface cannot
 * appear quietly — which is precisely how DOR-467 happened.
 *
 * The input is parsed against the capability's own schema before gating, so the
 * approval binds to the same canonical value `dorkos call` would produce for the
 * same action, and a token minted on one surface is honored on the other.
 *
 * @param registry - The composed capability registry.
 * @param id - The capability id the caller is about to perform.
 * @param input - Raw input; parsed against the capability's `input` schema.
 * @param context - Who is calling, any approval token, and any trusted marker.
 * @param options.change - For a capability with `describeApprovalChange`: the
 *   description the caller computed with it, bound into the approval exactly as
 *   `registry.invoke` binds it. Required for such a capability.
 * @returns What the gate decided. Proceed only on `allowed`.
 * @throws If no capability is registered under `id`, or if `input` fails schema
 *   validation (a `ZodError`).
 */
export async function authorizeCapability(
  registry: CapabilityRegistry,
  id: string,
  input: unknown,
  context: CapabilityInvocationContext,
  options: { change?: string } = {}
): Promise<AuthorizeDecision> {
  // Decided as the gate decides it: a moved tool by its old name (C9a).
  const capability = gateViewOf(registry.get(id));
  if (!capability) {
    throw new Error(`Capability registry: no capability registered for id "${id}".`);
  }
  // A capability that binds its approval to a description of the change must
  // be authorized with that description, or a token minted here would bind
  // the input alone and never match one minted by `registry.invoke`.
  if (capability.describeApprovalChange && options.change === undefined && !context.trusted) {
    throw new Error(
      `Capability gate: "${id}" binds its approval to a described change; pass it as ` +
        '`options.change` (the same text its `describeApprovalChange` returns).'
    );
  }
  // The same contradiction `registry.invoke` refuses, refused in this seam too.
  // Unreachable today — this function's only caller cannot produce the pair — but
  // an invariant that holds in one of two entry points is not an invariant, and
  // the next caller of this seam should inherit it rather than rediscover it.
  if (context.trusted !== undefined && context.identity !== undefined) {
    throw new Error(
      `Capability gate: "${id}" was authorized with both a trusted-caller marker and an agent ` +
        `identity (${context.identity.agentPath}). A trusted call is one no machine principal ` +
        `made; these cannot both hold.`
    );
  }
  // The member gate, as `registry.invoke` runs it: once, for every caller, trusted
  // callers included, before the tier gate (spec `member-checks` §7.1).
  const member = registry.memberGateFor(id, input, context);
  if (member && !member.allowed) return { outcome: 'member_refused', payload: member.refusal };
  // A trusted caller has already proved it may decide the approval this gate
  // would ask for, so asking is redundant — see `trusted-caller.ts`. Checked by
  // `instanceof`, never truthiness: a JSON round-trip of a real marker is a
  // truthy plain object, and treating that as trust is the whole bypass.
  if (context.trusted !== undefined) {
    if (!isTrustedCaller(context.trusted)) {
      throw new Error(
        `Capability gate: "${id}" was authorized with a \`trusted\` value that is not a ` +
          `trusted-caller marker. Only \`trustedCaller\` can mint one.`
      );
    }
    return { outcome: 'allowed' };
  }
  return enforceCapabilityTier({
    ...(await gatedCall(capability, id, input, context)),
    ...(options.change !== undefined ? { change: options.change } : {}),
  });
}

/**
 * One call as the gate decides it, for a caller that owns its own effect: the input parsed, and
 * the permission resolved with the key's level on top.
 */
async function gatedCall(
  capability: GateView<CapabilityDefinition>,
  id: string,
  input: unknown,
  context: CapabilityInvocationContext
): Promise<TierEnforcementRequest> {
  const parsed = capability.input.parse(input);
  const resolved = await resolveCallPermission({
    action: capability,
    input: parsed,
    ...(context.identity ? { identity: context.identity } : {}),
  });
  // A program's key whose level asks first is asked here too, by this action's own id: every
  // HTTP door hands `keyWrites` over (`routes/caller-account-facts.ts`).
  const call = { spendAsks: false, keyWrites: context.keyWrites, id, input: parsed };
  return {
    boundCaller: boundKeyOf(context.keyWrites),
    action: capability,
    input: parsed,
    permission: heldPermission({ permission: resolved, action: capability }, call),
    ...(context.identity ? { identity: context.identity } : {}),
    ...(context.approvalToken ? { approvalToken: context.approvalToken } : {}),
    retryChannel: context.retryChannel ?? 'http-header',
  };
}

/**
 * {@link authorizeCapability} for one call that performs the same action several times, so that
 * one yes can cover all of them: a call carries one approval, and an approval works once.
 *
 * Every input meets the member gate and has its own permission resolved. One refused input
 * refuses the whole call, before a card is built. If any would ask, one card asks about the
 * batch, and its yes fits exactly what {@link CapabilityBatchCard.bound} and its detail say.
 * Every outcome comes from {@link enforceCapabilityTier}, which writes its audit row.
 *
 * @param registry - The composed capability registry.
 * @param batch - The action, its inputs and its card.
 * @param context - Who is calling, and any approval token. Never a trusted marker.
 * @returns What the gate decided. Proceed only on `allowed`.
 * @throws If the batch is empty, or its capability is unknown or binds a described change, if a
 *   trusted marker came with it, or if an input fails schema validation (a `ZodError`).
 */
export async function authorizeCapabilityBatch(
  registry: CapabilityRegistry,
  batch: CapabilityBatch,
  context: CapabilityInvocationContext
): Promise<AuthorizeDecision> {
  const { id, inputs } = batch;
  const capability = gateViewOf(registry.get(id));
  if (!capability || capability.describeApprovalChange || inputs.length === 0) {
    throw new Error(`Capability gate: "${id}" cannot be authorized as a batch.`);
  }
  if (context.trusted !== undefined) {
    throw new Error(`Capability gate: a batch of "${id}" takes no trusted marker.`);
  }
  for (const input of inputs) {
    const member = registry.memberGateFor(id, input, context);
    if (member && !member.allowed) return { outcome: 'member_refused', payload: member.refusal };
  }
  const calls = await Promise.all(inputs.map((input) => gatedCall(capability, id, input, context)));
  const standing = (...any: GateStanding[]) => calls.find((call) => any.includes(standingOf(call)));
  const refused = standing('blocked', 'revoked');
  const asking = standing('asks');
  if (refused || !asking) return enforceCapabilityTier(refused ?? calls[0]!);
  const { sentence, detail, bound } = await batch.card();
  // A call that ended while its card was built asks nobody.
  context.signal?.throwIfAborted();
  return enforceCapabilityTier({
    ...asking,
    action: { ...capability, approvalSentence: () => sentence },
    input: bound,
    change: detail,
  });
}
