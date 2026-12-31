/**
 * What the permission gate is asked about and what it answers: types only, and no code.
 * The gate itself is `tier-enforcement.ts`, which exports every one of these.
 *
 * @module services/core/capabilities/approval-card/tier-decision
 */
import type { ApprovalServiceAction } from '@dorkos/shared/approval-schemas';
import type { RequestField } from '@dorkos/shared/approval-request';
import type { ActionConsent, CapabilitySource, CapabilityTier } from '@dorkos/shared/capabilities';
import type { PermissionAreaId, PermissionSource } from '@dorkos/shared/permissions';
import type { TierDeniedPayload } from '@dorkos/shared/tools-port';

import type { AgentIdentity } from '../../agent-identity/agent-identity-service.js';
import type {
  ApprovalService,
  ApprovalSubjectDeclaration,
  SubjectBinding,
} from '../../approvals/index.js';
import type { ApprovalRequiredPayload } from '../approval-required-payload.js';
import type { CallPermission } from '../permission-enforcement.js';

/**
 * What an action writes for its card's detail: the text, or, when it had to
 * shorten one, the text shown and the whole of it. The whole is kept with the
 * request text the person can read behind the card, never on the card.
 */
export type CardDetail = string | { readonly text: string; readonly whole: string };

/**
 * The thing whose tier is being enforced, reduced to the FOUR fields this gate
 * actually reads.
 *
 * A `CapabilityDefinition` satisfies this structurally, so the registry path is
 * unchanged. The reason it is stated separately is DOR-468: an effect that is not a
 * registry capability still needs the same gate. Rather than build a second
 * enforcement path beside this one, it presents itself here as a `GatedAction` (the
 * shape-apply route does; the hand-registered MCP tools did until they became
 * capabilities, C9b).
 *
 * This is the SMALLEST shape that works, and it is deliberately not a synthetic
 * `CapabilityDefinition`: a hand-registered tool has no Zod `input` object, no
 * `output`, no `surfaces`, and no registry `invoke`, so faking those would be four
 * lies to satisfy a type. What the gate needs is an identity to bind an approval
 * to, a title a person can read, a tier to decide on, and the fields the card may
 * show. That is all this asks for.
 */
export interface GatedAction {
  /**
   * Stable identifier the approval binds to. A capability's `domain.verb` id, or
   * a hand-registered MCP tool's name (which has no dot, so the two id spaces
   * cannot collide).
   */
  id: string;
  /** Human-facing title, as the operator's approval card shows it. */
  title: string;
  /**
   * The capability's own id, when it is gated by an older one
   * (`declarations/gate-action.ts`): bound into the approval beside {@link id}.
   */
  boundCapabilityId?: string;
  /**
   * Where the action came from, when a running extension contributed it
   * (DOR-2685). Its title is then the extension author's text, and the card
   * names the extension.
   */
  source?: CapabilitySource;
  /** Permission tier. This, and nothing about the caller, decides whether to gate. */
  tier: CapabilityTier;
  /**
   * The permission area the action belongs to, or `null` when its tier alone
   * decides (spec `agent-permissions` D2). Required, so an action cannot reach
   * the gate without somebody having decided it.
   */
  area: PermissionAreaId | null;
  /**
   * The other areas this call reaches, decided from its input. See
   * `CapabilityDefinition.areasForInput`; `permission-enforcement.ts` applies it.
   */
  areasForInput?: (input: unknown) => readonly PermissionAreaId[];
  /**
   * What the action's consent is about. See `CapabilityDefinition.consent`;
   * `permission-enforcement.ts` hands it to the resolver.
   */
  consent?: ActionConsent;
  /** The input fields the approval card may show. Required on `destructive`. */
  approvalDisplayFields?: readonly string[];
  /**
   * A display-only view of the input the card's fields are read from. See
   * `CapabilityDefinition.approvalView`.
   */
  approvalView?: (input: unknown, sessionId?: string) => Record<string, unknown>;
  /**
   * The one input field whose FULL value the card carries, when the action
   * declares one (DOR-1698). Read here rather than by a surface, so every
   * channel that reaches this gate produces the same card.
   */
  approvalDetailField?: string;
  /**
   * The card's detail drawn from the input, used when no other detail exists.
   * See `CapabilityDefinition.approvalViewDetail`.
   */
  approvalViewDetail?: (input: unknown) => CardDetail | undefined;
  /**
   * Texts this one call's card shortens that are in no argument, whole: kept
   * with the request text the person can read behind the card. Set by an
   * escalator that writes the card's `change` (`tool-call-escalation.ts`).
   */
  approvalBesides?: readonly RequestField[];
  /**
   * The card's sentence after the asker's name, when the action writes its own.
   * See `CapabilityDefinition.approvalSentence`.
   */
  approvalSentence?: (input: unknown) => string;
  /**
   * Which argument names the thing being acted on, and which registry knows it
   * by name (DOR-1929).
   *
   * Distinct from {@link approvalDisplayFields}, which answers "show this" — this
   * answers "this one IS the target", and only the second can be looked up. An
   * action declaring it gets a card that names its subject; an action without
   * one renders exactly as it always did.
   *
   * The gate does not resolve it: resolution is async and this function is not.
   * The caller resolves it (`approvals/approval-subject.ts`) and passes the
   * result as `TierEnforcementRequest.subject`.
   */
  approvalSubject?: ApprovalSubjectDeclaration;
}

/**
 * Why a destructive call is not running yet, where the answer is "a BRAND-NEW
 * approval was just minted for it".
 *
 * Every member here is a reason `ask()` is called with, and `ask()` records a
 * fresh request and hands back a fresh token. That is what makes this union the
 * discriminator for the in-session hold (DOR-987): a caller can only wait on a
 * decision it just asked for.
 *
 * - `no_approval` — nothing was presented; a request has just been recorded.
 * - `expired` — the decision window closed before the token was spent.
 * - `already_used` — the token was already spent; approvals work once.
 * - `wrong_action` — a live token for a DIFFERENT action was presented. The
 *   original approval is left untouched, and a request for THIS action is made.
 * - `unknown_token` — no approval matches the presented token.
 */
export type FreshAskReason =
  'no_approval' | 'expired' | 'already_used' | 'wrong_action' | 'unknown_token';

/**
 * Why a destructive call is not running yet.
 *
 * {@link FreshAskReason} plus the one reason that is NOT a fresh ask:
 * `awaiting_decision` — the presented token is real, but nobody has decided, so
 * the SAME approval is echoed back rather than a second card stacked on the
 * operator.
 */
export type ApprovalRequiredReason = FreshAskReason | 'awaiting_decision';

/**
 * Proof that a person already said yes to this exact call, threaded onto the
 * invocation context so a capability whose handler runs its own confirmation flow
 * does not ask twice.
 *
 * A discriminated union rather than one shape, because the two answers are not the
 * same event and the audit trail must not pretend they are: one is a person
 * deciding this call, the other is a permission setting a person made earlier and
 * can change at any time. A handler that only needs "somebody said yes" can keep
 * testing for presence and ignore the tag.
 */
export type GrantedApproval =
  /** A person decided THIS call, and the approval was spent to allow it. */
  | {
      via: 'approval';
      approvalId: string;
      authorityBindingDigest?: string;
      /** The signed-in account that said yes; absent when nobody was signed in. */
      decidedByUserId?: string;
      /**
       * What the approval was bound to about its subject: the agent's id and
       * real folder, as they are, never the card's short form. The token's hash
       * covers it, so the write can check it acts on that agent (DOR-5626).
       */
      subjectBinding?: SubjectBinding;
    }
  /**
   * The action's permission resolved to Allowed, so it ran without a card. The
   * source says which layer allowed it (spec `agent-permissions` D6). A connected-app row's Allowed
   * is bound to the call's authority too, and only such a grant runs a high-risk app action.
   */
  | { via: 'permission'; source: PermissionSource; authorityBindingDigest?: string }
  /**
   * A connected-app action waited out its cancel window and nobody cancelled it (spec
   * `trusted-by-default-flip` §5.6), bound to its authority: the broker refuses it elsewhere.
   */
  | { via: 'hold'; holdId: string; authorityBindingDigest: string }
  /** A Linear archive a person's yes covers (DOR-5645), bound to its authority the same way. */
  | { via: 'allowance'; authorityBindingDigest: string };

/**
 * What the gate decided, discriminated by `outcome`.
 *
 * `allowed` is the only outcome a choke point may proceed on. The other two carry
 * the payload to return to the caller verbatim.
 */
export type TierEnforcementDecision =
  | { outcome: 'allowed'; approval?: GrantedApproval }
  | { outcome: 'approval_required'; payload: ApprovalRequiredPayload }
  | { outcome: 'denied'; payload: TierDeniedPayload };

/**
 * What `authorizeCapability` decides: the tier gate's decision, or the member
 * gate's refusal (spec `member-checks` §7.1), which the route answers as the
 * capability's own refusal (`403 forbidden` with its sentence).
 */
export type AuthorizeDecision =
  | TierEnforcementDecision
  | { outcome: 'member_refused'; payload: { readonly error: string; readonly code: string } };

/**
 * A destructive call an Allowed permission allowed without asking
 * anyone.
 *
 * The one `allowed` decision that reaches the audit hook. Every other allowed call
 * is recorded by the registry's attribution observer instead, so reporting them
 * here too would describe one invocation twice — but "DorkOS did not ask you about
 * this" is a fact no other observer knows, and it is the whole answer to "what did
 * my agent do while I was not being asked".
 */
export interface AutoApprovedAttempt {
  /** Discriminator. Always `allowed`. */
  outcome: 'allowed';
  /** What allowed it. */
  approval: Extract<GrantedApproval, { via: 'permission' }>;
}

/** One gated attempt, for the audit trail. */
export interface TierEnforcementAttempt {
  /** The capability or hand-registered MCP tool the caller tried to run. */
  action: GatedAction;
  /**
   * The agent that tried, when it identified itself. Absent for an unidentified
   * caller — which is still audited, because an anonymous attempt at something
   * irreversible is exactly the event an operator most wants a record of.
   *
   * Usually present on an {@link AutoApprovedAttempt}: only an agent's own
   * settings can hold an action-level Allowed on a destructive action, unless a
   * person set one as the default.
   */
  identity?: AgentIdentity;
  /** The person that tried, when the door named one; never beside {@link identity}. */
  person?: AskingPerson;
  /**
   * What the gate decided. Ordinary allowed calls are absent (the attribution
   * observer records those); {@link AutoApprovedAttempt} is the one exception.
   */
  decision:
    | Extract<TierEnforcementDecision, { outcome: 'approval_required' | 'denied' }>
    | AutoApprovedAttempt;
  /**
   * The permission the gate resolved for this call, when the action has an area.
   * Recorded on the audit line so "why was this refused" names the layer.
   */
  permission?: { state: CallPermission['state']; source: PermissionSource };
  /** The connected-app action an Allowed let through, so the line names it and not the tool. */
  serviceAction?: Pick<ApprovalServiceAction, 'actionName' | 'serviceName' | 'accountLabel'>;
}

/** A person whose call the gate decided: their account, or none while login is off. */
export interface AskingPerson {
  readonly userId?: string;
}

/** What `initCapabilityTierGate` wires the gate to at boot. */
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

/** The one card a batch is asked about with, every word and value from the server's own check. */
interface CapabilityBatchCard {
  /** The card's sentence, after the asker's name. */
  readonly sentence: string;
  /** Everything the yes covers, in full. Shown, and bound with {@link bound}. */
  readonly detail: string;
  /** What the yes is bound to. */
  readonly bound: unknown;
}

/** One action performed several times by one call, asked about once. */
export interface CapabilityBatch {
  /** The capability the caller is about to perform. */
  readonly id: string;
  /** Raw input for each time, parsed against the capability's `input` schema. */
  readonly inputs: readonly unknown[];
  /** Build the card. Run only when somebody must be asked. */
  readonly card: () => Promise<CapabilityBatchCard>;
}

/**
 * The grant a settings Allowed gives, bound to the call's authority when a connected-app row is
 * what allowed it.
 *
 * @param permission - The resolved Allowed permission.
 * @param digest - The connected-app call's authority digest, when it has one.
 */
export function settingsGrant(
  permission: { readonly source: PermissionSource; readonly appRowAllows?: true },
  digest: string | undefined
): Extract<GrantedApproval, { via: 'permission' }> {
  const bound = permission.appRowAllows && digest !== undefined;
  return {
    via: 'permission',
    source: permission.source,
    ...(bound ? { authorityBindingDigest: digest } : {}),
  };
}
