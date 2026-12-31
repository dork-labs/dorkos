/**
 * The runtime half of the Capability Registry: how a service domain declares a
 * capability exactly once (spec `capability-registry`, task 2.1).
 *
 * A {@link CapabilityDefinition} pairs a capability's identity (id, title,
 * model-facing description, permission tier), its Zod input/output contract,
 * the surfaces it projects onto, and a transport-neutral `invoke` handler.
 * From this single declaration every agent-facing surface is generated (both
 * MCP servers, CLI operator verbs, OpenAPI paths, self-description catalog) —
 * later phase-2 tasks build those projections; this module is only the spine.
 *
 * This module imports no domain (operator, marketplace, …): domains migrate
 * ONTO the registry (task 2.2), never the other way round, so the spine stays
 * dependency-free and cycle-free.
 *
 * ## The result-wrapping seam
 *
 * `invoke` returns PLAIN typed data (`z.infer<Out>`), NOT an MCP
 * `{ content: [...] }` envelope. The phase-1 descriptor handlers wrapped their
 * payloads into text-content blocks themselves; under the registry that
 * wrapping belongs to the transport adapters (task 2.2's
 * `registerCapabilitiesAsMcpTools`), which call `invoke`, then serialize the
 * plain result into whatever shape their transport needs (MCP `CallToolResult`,
 * an HTTP JSON body, a CLI render). Redaction and other payload semantics that
 * must hold on EVERY surface stay inside `invoke` (ADR 260725-152018); only the
 * envelope shape is the adapter's job.
 *
 * @module services/core/capabilities/capability-definition
 */
import type { z } from 'zod';
import type { Logger } from '@dorkos/shared/logger';
import type {
  ActionConsent,
  CapabilitySource,
  CapabilityTier,
  CapabilitySurfaces,
} from '@dorkos/shared/capabilities';
import type {
  CapabilityHandlerContext,
  CapabilityInvocationContext,
  CapabilityPreflightResult,
} from './registry.js';
import type { InSessionCardKind } from './in-session-card.js';
import type { PermissionAreaId } from '@dorkos/shared/permissions';
import type { ApprovalSubjectDeclaration } from '../approvals/approval-subject.js';
import type { CardDetail } from './approval-card/tier-decision.js';
import type { GrantedApproval } from './tier-enforcement.js';
import type { CapabilityConfirmFirst } from './declarations/confirm-first.js';
import type { CapabilityStepUpHold } from './declarations/step-up-hold.js';
import type { CapabilityCallerSplit } from './caller-split/declaration.js';
import type {
  PermissionForAction,
  ToolCallEscalation,
  ToolCallEscalatorCall,
} from './tool-call-escalation.js';
import type { LegacyGateActionId } from './declarations/gate-action.js';
import type { CapabilityService } from './declarations/requires.js';
import type { CallerIdentity } from './context/caller.js';
import type { RoomAuthorAccess } from './context/room-author.js';
import type { CapabilityHttpError } from './declarations/refusal-sentences.js';
import type { ProblemCode } from '@dorkos/shared/problem';

/**
 * The service-dependency bag threaded into every capability's `invoke` at boot,
 * following the existing pattern (`AgentToolDeps`, `MarketplaceMcpDeps`): a flat
 * interface of service handles constructed once in `index.ts` and captured by
 * {@link composeRegistry}.
 *
 * The spine declares only the boot infra every domain shares. Migrating domains
 * (task 2.2) EXTEND this interface with the service handles they need — the same
 * way `AgentToolDeps` grew — and each capability's `invoke` narrows to the subset
 * it actually reads. It is deliberately not generic: a single concrete bag keeps
 * every call site and every downstream projection uniform.
 */
export interface CapabilityDeps {
  /** Structured logger threaded at boot; any capability may log through it. */
  logger: Logger;
  /**
   * Which services this server runs, read at call time (C9b): the one fact a
   * capability's `requires` is decided by on every surface. Absent, none runs.
   */
  runningServices?: () => ReadonlySet<CapabilityService>;
}

/**
 * How a capability may run from a sign-in on the network (ADR 261125-114705,
 * decision 3):
 *
 * - `lowers-power`: the action only lowers an agent's power, like stopping it,
 *   so the stop button works from any device. Never on one that raises it:
 *   `agent.resume` stays refused.
 * - `person-held`: a person's own action they may take from another device on
 *   purpose. Only a person-only capability (`surfaces.http.audience: 'person'`)
 *   may declare it, and the mount holds it to the network hold: from a device
 *   the owner did not let run agents, the request never proves the owner
 *   (`context.request.ownerProven` is false) and says so
 *   (`context.request.heldNetworkOwner`), so the handler can give no more than its
 *   no-owner allowance.
 * - `handler-rules`: a hand route that answered the network on purpose, moved onto
 *   the mount (DOR-4978). The mount lets the call through and the handler's
 *   own network rules decide: no raise, no standing yes, the turn limit, no
 *   reason on a held Deny, each read from `context.request.fromNetwork` or
 *   `context.request.networkTurnHeld`. It grants nothing the hand route did not:
 *   each moved route's reach and rules are pinned by method and path in
 *   `http/hand-routes/network-reach.baseline.json`. Behind a caller bar it is the
 *   only mode allowed, and only on the routes that baseline marks barred.
 */
export type CapabilityNetworkMode = 'lowers-power' | 'person-held' | 'handler-rules';

/**
 * A refusal status a capability's HTTP route may document on its own. `502` and the rest after
 * `415` are for a moved hand route's own refusals ({@link ownRefusals}): an upstream
 * that failed, a row that is gone or locked, a limit that is spent (`429`), a full disk.
 */
export type CapabilityHttpErrorStatus =
  | (400 | 403 | 404 | 409 | 410 | 412 | 413 | 415 | 422 | 423 | 426 | 429)
  | (500 | 501 | 502 | 503 | 504 | 507);

/**
 * A capability declared by a service domain: the single source of truth every
 * agent-facing surface is generated from.
 *
 * The generic parameters are erased to the array-element boundary by
 * {@link defineCapability}, which type-checks the `invoke` handler against the
 * declared schemas before erasing — so a registry holds a homogeneous
 * `CapabilityDefinition[]` while each definition site stays fully type-checked.
 *
 * Confirmation-gated capabilities (e.g. `marketplace.install`,
 * `marketplace.create_package`) model their approval-token state machine INSIDE
 * `invoke` and their `output` schema (a `requires_confirmation` result carrying
 * a token, re-invoked with that token) — by design, there is no declarative
 * "needs confirmation" flag on the definition. The registry treats these as
 * ordinary capabilities; that trust boundary lives in the handler.
 *
 * The `tier` gate is the separate, declarative one, and it runs OUTSIDE the
 * handler, inside `registry.invoke` itself (`tier-enforcement.ts`, DOR-467) — so
 * it cannot be reached around. A handler that also gates itself reads
 * `context.approval` (or `context.trusted`) so the two never ask a person twice
 * for one action.
 *
 * @template In - The Zod input schema type.
 * @template Out - The Zod output schema type.
 */
export interface CapabilityDefinition<
  In extends z.ZodType = z.ZodType,
  Out extends z.ZodType = z.ZodType,
> {
  /**
   * Stable `${domain}.${verb}` identifier, e.g. `config.get`,
   * `marketplace.install`. The prefix must equal the owning domain's name.
   */
  id: `${string}.${string}`;
  /** Human-facing title. */
  title: string;
  /**
   * Model-facing description (ACI style): what the capability does and when to
   * reach for it, written for the agent that will decide to call it.
   */
  description: string;
  /**
   * Permission tier. Enforced inside `registry.invoke` before this handler runs,
   * so `destructive` really does mean "a person has to say yes first" (see
   * `tier-enforcement.ts`).
   */
  tier: CapabilityTier;
  /**
   * The permission area this action belongs to, or `null` for an action that is
   * always allowed on its tier alone (spec `agent-permissions` D2).
   *
   * Required, so a new capability cannot ship without somebody deciding it. The
   * capability gate resolves the area on every call (`permission-enforcement.ts`):
   * Blocked refuses, Ask raises the approval card, Allowed runs. Membership lives
   * here, beside the tier, and nowhere else (one fact per tool, DOR-499).
   */
  area: PermissionAreaId | null;
  /**
   * Why an action with `area: null` is always allowed. Required whenever `area`
   * is `null` (the conformance suite and the area census both check it), so the
   * absence of a switch is a recorded decision rather than a missing line.
   */
  areaNote?: string;
  /**
   * The other areas one particular call reaches, decided from its input (spec
   * `agent-permissions` D6). `operator.config_patch` is the one user: a patch
   * touching a setting only a person may change also reaches that setting's
   * floor area.
   *
   * Can only make a call stricter: the gate resolves the static {@link area}
   * AND every area named here, area-level (the action's own entries belong to
   * its own area), and decides by the strictest state among them. Receives the
   * parsed input.
   */
  areasForInput?: (input: unknown) => readonly PermissionAreaId[];
  /**
   * Whether one particular call always asks a person, decided from its input
   * (DOR-3107): an Allowed area does not let it run on its own. Can only make a
   * call stricter. `permissions.change` is the one user: an agent's change that
   * could loosen any agent's settings needs a person's yes.
   */
  alwaysAsksForInput?: (input: unknown) => boolean;
  /**
   * The action asks by default whatever its area says, like one whose card shows a change
   * (`describeApprovalChange`). A person may set this exact action to Allowed.
   */
  asksByDefault?: true;
  /**
   * Whether one call still asks when a person set this action to Allowed, decided from its input:
   * part of the call is a decision that Allowed doesn't cover.
   */
  asksWhenAllowedForInput?: (input: unknown) => boolean;
  /**
   * Directional controls in a declared area: narrowing skips Ask; widening asks even at Full.
   * A narrowing classification based on caller-supplied before-values MUST check those values
   * against live state before changing anything. Blocked and inactive identities still refuse.
   * `undefined` leaves the call to the level, as if the field were absent.
   */
  permissionDirectionForInput?: (input: unknown) => 'narrow' | 'widen' | undefined;
  /**
   * The settings only a person may change that one call RAISES, named for a refusal (DOR-3426):
   * `config_patch` names each operator-only key it writes that is not its strictest value. At Full
   * such a call is refused with these names; an empty list with {@link areasForInput} still
   * reaching past the action's own area means the call only turns those settings down.
   */
  personSettingsRaisedForInput?: (input: unknown) => readonly string[];
  /**
   * What a destructive action's consent is about, when it is more than the
   * action itself. `'third-party-code'` marks an action that puts code someone
   * else wrote where DorkOS will run it (`mcp.add`, `mcp.update`): an area-level
   * Allowed on it still asks (ADR `261006-225605`). Absent, a destructive action
   * runs, recorded, when its area resolves Allowed.
   */
  consent?: ActionConsent;
  /** Zod input contract; validated before `invoke`, projected as JSON Schema. */
  input: In;
  /** Zod output contract; projected as JSON Schema in the catalog. */
  output: Out;
  /** The MCP / CLI / HTTP surfaces this capability projects onto. */
  surfaces: CapabilitySurfaces;
  /**
   * The input fields the approval card may show, as dotted paths, in the order a
   * person should read them.
   *
   * An allowlist rather than a redaction list, because the failure it prevents is
   * a field nobody thought about reaching a card. The summary is broadcast on the
   * global event stream and returned by `GET /api/approvals/pending`, which agents
   * can read — so `marketplace.uninstall`'s own `confirmationToken` field, whose
   * description tells a model to re-call with a token, would otherwise publish a
   * live secret to every connected cockpit.
   *
   * Declare this on any `destructive` capability — conformance fails one that does
   * not, and one that names a secret-shaped field. Omitting it is otherwise safe
   * but blunt: every top-level field is shown except those whose NAME says secret
   * (`approval-summary.ts`), and a nested object renders as an unhelpful
   * `details` — naming `options.purge` here fixes that.
   *
   * **Order most-consequential-first.** The whole sentence is capped at
   * `APPROVAL_SUMMARY_MAX_LENGTH`, and while today's cards are nowhere near it (312
   * characters worst case), a capability declaring several long string fields could
   * push a later one past the cap. The field that decides how much damage the action
   * does should never be the one at risk of being cut.
   */
  approvalDisplayFields?: readonly string[];
  /**
   * The ONE input field a person has to read in full before answering, as a
   * dotted path. Its value is carried to the card verbatim, beside the summary
   * sentence rather than inside it.
   *
   * This exists because {@link approvalDisplayFields} cannot answer the question
   * for every capability, and the gap is a real one rather than a cosmetic one
   * (DOR-1698). A summary value is capped at 80 characters so that no single
   * argument can crowd out another, which is right when the value is a package
   * name and wrong when the value IS the decision — the new text of the file
   * that tells an agent what it must not do. Review reproduced the attack: 2,000
   * characters whose first 80 were the current boundaries verbatim, with the
   * part that undid them past the clamp, approved by an operator who could not
   * see it.
   *
   * Rules, all of them checked by the conformance suite:
   *
   * - Only a `destructive` capability may declare one. A tier that does not stop
   *   has no card to put it on.
   * - It must name a real top-level field of the capability's own `input`.
   * - It must NOT also appear in {@link approvalDisplayFields}: the point is one
   *   full rendering, not a truncated copy beside a complete one.
   * - Its name must not read as a secret, for the same reason the display fields'
   *   do not — this value reaches the global event stream and the agent-readable
   *   pending list.
   *
   * Bounded at `APPROVAL_DETAIL_MAX_LENGTH` where it is stored, so a capability
   * whose field could exceed that must cap its own input lower.
   */
  approvalDetailField?: string;
  /**
   * A display-only view of the input, which {@link approvalDisplayFields} are
   * read from instead of the raw input. The approval still binds to the real
   * input; this only changes what the card's sentence can say.
   *
   * For an action whose input is one nested object a card cannot show usefully
   * (`operator.config_patch`'s `patch` renders as "details"), so it can list the
   * settings a call changes. The view must leave out anything secret: it reaches
   * the same broadcast card every other display field does. It gets the calling
   * chat, when there is one, for a card that names what that chat's call found.
   */
  approvalView?: (input: unknown, sessionId?: string) => Record<string, unknown>;
  /**
   * The card's detail, drawn from the input, for a card whose sentence can only
   * hold a count (DOR-4775). Used only when the call has no other detail
   * ({@link describeApprovalChange} or {@link approvalDetailField}); an empty
   * string or `undefined` means none. Like {@link approvalView} it is
   * display-only: the approval still binds to the real input alone.
   *
   * Allowed on any tier, unlike {@link approvalDetailField}. That rule exists
   * because a tier that never stops has no card; this one serves an `act`
   * capability that does stop, on a card where the 80-character value cap
   * would otherwise hide part of the list (`operator.config_patch`). It must leave out
   * anything secret. One that shortens a text returns the whole beside it ({@link CardDetail}).
   */
  approvalViewDetail?: (input: unknown) => CardDetail | undefined;
  /**
   * The card's whole sentence after the asker's name, for a card the usual
   * "wants to run <title> with <fields>" reads badly on (DOR-4775:
   * `wants to change 9 settings. 4 need you: tunnel.enabled, …`). Takes the
   * place of {@link approvalDisplayFields} in the sentence only; they are still
   * declared, for the conformance rules. Core capabilities only: an extension's
   * definition never carries it. Swept for secrets like every sentence, and must
   * name nothing secret.
   */
  approvalSentence?: (input: unknown) => string;
  /**
   * Which argument names the thing being acted on, and which registry knows it
   * by name (DOR-1929). Expected on any action that can raise a card and whose
   * target is an opaque id, so the card says WHICH room, agent or task it is
   * about. `registry.invoke` resolves it before the gate; see
   * `approvals/approval-subject.ts`.
   */
  approvalSubject?: ApprovalSubjectDeclaration;
  /**
   * Bind this capability's approvals to the caller key as well as to the input
   * (spec `send-to-an-agent` §6.2): another caller's retry does not fit and
   * spends nothing, and the approved retry keeps its caller, named by its own
   * credential. A program's key is bound with or without it
   * (`context/bound-caller.ts`). For a handler that acts as whoever is calling.
   * A call with no caller is refused before the gate, so no card is raised for
   * it. The census in `caller-in-call.test.ts` pins who declares it.
   */
  approvalBindsCaller?: true;
  /**
   * What the card calls a caller that is not an agent (a program by its name, a
   * peer credential by its own), for a capability with
   * {@link approvalBindsCaller}. Read from the server's records, never the call.
   */
  approvalRequester?: (deps: CapabilityDeps, caller: CallerIdentity) => string | undefined;
  /**
   * Name the subject from the state the call would change, in place of the
   * registry lookup {@link approvalSubject} declares (DOR-5626): for a target a
   * call may name by its folder, only the file the write changes can say which
   * agent it is. Its kind is {@link approvalSubject}'s. `undefined`, or a throw,
   * leaves the card without a name, exactly as an unresolved id does. Core
   * capabilities only.
   */
  describeApprovalSubject?: (
    deps: CapabilityDeps,
    input: z.infer<In>,
    context: CapabilityInvocationContext
  ) => Promise<{ label: string; id: string; place?: string } | undefined>;
  /**
   * Describe the change this call would make, from the state it would change,
   * for the approval card (DOR-2328): one line per value, old → new, e.g.
   * `Model: claude-sonnet-4 → claude-opus-4`.
   *
   * {@link approvalDetailField} can only show what the caller SENT. When the
   * decision is "is this change all right?", the person also needs what is
   * there now, and only the server can read that. The description is computed
   * before the gate on every call that reaches it, and it does two jobs:
   *
   * - it is the card's detail, shown whole beside the summary;
   * - it is BOUND into the approval with the input, so a token granted for one
   *   description does not fit a retry whose description differs. If the state
   *   moved between the card and the retry, the old approval is refused and a
   *   fresh card says what would change now. A person never approves one
   *   change and has another applied.
   *
   * Return `undefined` when the call would change nothing; the handler then
   * refuses it. Rules, checked by the conformance suite: only a `destructive`
   * capability may declare it, and not together with {@link approvalDetailField}
   * (one detail per card).
   */
  describeApprovalChange?: (
    deps: CapabilityDeps,
    input: z.infer<In>,
    context: CapabilityInvocationContext
  ) => Promise<string | undefined>;
  /**
   * Decide a call whose ARGUMENTS reach a permission action of their own as
   * that action (DOR-3703): the capability form of a hand-registered tool's
   * escalator (`tool-call-escalation.ts`), asked with the same call and
   * answering the same way. `registry.invoke` asks it after the permission is
   * resolved and before the tier decides, and notes how an escalated call got
   * through, for the handler to read back with `escalatedGrantFor(input)`.
   *
   * `null` leaves the call to the capability's own permission. An answer is
   * held to "never looser": the tier never drops, and a call decided as
   * another action keeps at least the capability's own permission. Only a call
   * left as the capability's own action may be let through, to a handler that
   * refuses it whole. A trusted caller (a person) is never asked about, and an
   * escalator that throws decides the call as Blocked, with no card.
   * `permissionFor` resolves another action's permission for this same call.
   */
  escalate?: (
    deps: CapabilityDeps,
    call: ToolCallEscalatorCall<z.infer<In>>,
    permissionFor: PermissionForAction
  ) => Promise<ToolCallEscalation | null>;
  /**
   * The audit log's action name for this capability's calls, kept for a tool
   * that moved onto the registry from the hand-registered gate, which recorded
   * `mcp.<tool name>` and which people may filter on.
   *
   * With it, the registry's observer records each `act` or `destructive` call
   * the way that gate did: one audit row under this name, as the calling
   * agent, with the outcome, the subject and the approval spent, and no
   * Activity row; reads are not recorded. Without it, nothing changes.
   */
  auditAction?: `mcp.${string}`;
  /**
   * A person's own call that ran leaves no audit row, as the hand route it replaces left none.
   * Never a refused or failed call, nor one from an agent, a key or a caller nobody could name.
   * Only the ids `UNRECORDED_CAPABILITY_IDS` lists may declare it (`context/unrecorded-call.ts`).
   */
  personCallsUnrecorded?: true;
  /**
   * The hand-registered tool name this capability is gated by: its stored
   * permissions, approvals, card and refusals keep that id (C9a). Only a name on
   * the frozen list in `declarations/gate-action.ts`, and only the capability's
   * own MCP tool name; `registry.invoke` decides every call through
   * `gateViewOf`, never the capability's own id.
   */
  gateActionId?: LegacyGateActionId;
  /**
   * The services this capability needs running (`declarations/requires.ts`,
   * C9b). When one is not, it is listed on no MCP server and in no catalog, and
   * a call answers one named refusal. Only names on the closed list.
   */
  requires?: readonly CapabilityService[];
  /**
   * Draw an inline CARD in the conversation this capability was called from
   * (DOR-1004) — a surface the person acts on, in the chat, instead of a link
   * pasted into the agent's reply.
   *
   * Declarative on purpose: the capability says WHAT belongs on screen and the
   * in-session MCP projection decides whether there is a screen to put it on
   * (`in-session-card.ts`). The handler itself never learns which surface it is
   * running on, so the sessionless surfaces — external `/mcp`, HTTP — keep
   * returning the full payload for a caller that has no card to look at.
   *
   * Unlike the destructive-tier hold, a card does NOT stop the call: it is
   * pushed, the result is returned, and the turn ends. Anything a card is worth
   * drawing for (a browser OAuth round trip) outlasts any hold a turn can
   * afford.
   */
  inSessionCard?: InSessionCardKind;
  /**
   * This capability re-invokes ANOTHER action on the caller's behalf and passes a presented
   * approval token on to it (spec `agent-permissions` D8). Only the request tool
   * (`permissions.request_access`) declares it. It makes the tool advertise `approvalToken`, and
   * hands the presented token to the handler as `context.approvalToken`, which no other handler
   * ever receives. The token is still spent only by the gate, against the forwarded action's own
   * binding.
   */
  forwardsApproval?: true;
  /**
   * Resolve live server authority after parsing and before tier approval.
   *
   * Connector execution uses this hook so owner, actor, grant, target, and
   * arguments are bound to approval at the registry choke point. It runs for
   * trusted callers too; trust never substitutes for live domain authority.
   */
  preflight?: (
    deps: CapabilityDeps,
    input: z.infer<In>,
    context: CapabilityInvocationContext
  ) => Promise<CapabilityPreflightResult>;
  /**
   * Refuse, before the permission gate, a call its handler would refuse even with an approval, so
   * no card asks a person for it. Throw {@link CapabilityToolError} to refuse; return to go on.
   * The handler keeps its own check: this one only answers sooner. Not asked for a trusted caller.
   */
  refuseEarly?: (
    deps: CapabilityDeps,
    input: z.infer<In>,
    context: CapabilityInvocationContext
  ) => Promise<void>;
  /**
   * Whether a sign-in on the network may run this `act` or `destructive` capability over HTTP,
   * and on what terms. A network sign-in reads, and acts at the computer (DOR-2969), unless the
   * capability declares a mode (ADR 261125-114705, decision 3); see {@link CapabilityNetworkMode}.
   * The registry allows each mode only on the ids `NETWORK_MODE_CAPABILITY_IDS` lists for it.
   */
  network?: CapabilityNetworkMode;
  /**
   * A confirm-first hold (ADR 261125-114705, decision 4): the call runs only after the person
   * confirms it's them on the "Confirm it's you" sheet. The registry refuses it otherwise, and the
   * HTTP mount holds it for the sheet; see {@link CapabilityConfirmFirst}. Only a person-only
   * capability may declare one, and only the ids `CONFIRM_FIRST_CAPABILITY_IDS` lists.
   */
  confirmFirst?: CapabilityConfirmFirst<z.infer<In>>;
  /** With `http.stepUp`, what the hand routes' hold helper holds ({@link CapabilityStepUpHold}). */
  stepUpHold?: CapabilityStepUpHold<z.infer<In>>;
  /**
   * This capability holds a person and puts an agent on a card ({@link CapabilityCallerSplit}).
   * Only the ids `CALLER_SPLIT_CAPABILITIES` lists may declare one.
   */
  callerSplit?: CapabilityCallerSplit<z.infer<In>>;
  /**
   * Whether this capability's handler reads or writes as the caller's room
   * author (`context.roomAuthor`), fixed here and never chosen at call time or
   * from the HTTP method. Left out, it is a write: the stricter rung, so a new
   * capability fails closed. `PUT /api/read-cursors/{kind}/{id}` is a read, as
   * its hand route resolved it (ADR 261125-114705, amendment 13).
   */
  roomAuthorAccess?: RoomAuthorAccess;
  /**
   * With `http.bodyField`, the JSON body's schema for the API document, for a handler that checks
   * the body itself (its field's own schema lets anything through). Only described, never enforced.
   */
  httpBody?: z.ZodType;
  /**
   * The refusals this capability's HTTP route documents beyond the dispatcher's
   * standard ones, by status: what each means and, when the problem carries more
   * than the standard members, its schema (a stale save's file as it is now).
   * The OpenAPI document reads it (`openapi-projection.ts`), and so does the
   * mount for a status that declares the sentence a refusal says (`says`, which
   * may name a field of the validated input; `declarations/refusal-sentences.ts`).
   */
  httpErrors?: Readonly<Partial<Record<CapabilityHttpErrorStatus, CapabilityHttpError>>>;
  /**
   * A cancel window this call may wait out INSTEAD of the approval card (spec
   * `trusted-by-default-flip` §5.6). Only `connectors.execute_destructive`
   * declares one.
   *
   * Asked by the registry after the preflight, for a call that presented no
   * approval token. `undefined` means the call is not eligible, and the tier
   * gate decides it exactly as before. A function means it is: the registry
   * runs it in place of the gate, and it resolves with the `hold` approval the
   * handler runs on once nobody cancelled, or throws when somebody did.
   * `{ keptCardBecause }` means it would have been, but for that one reason,
   * which the card then says (DOR-3242, or the turn's outside text, spec `fewer-asks` §8.4).
   */
  cancelWindow?: (
    deps: CapabilityDeps,
    input: z.infer<In>,
    context: CapabilityInvocationContext,
    preflight: CapabilityPreflightResult
  ) => Promise<
    | (() => Promise<Extract<GrantedApproval, { via: 'hold' | 'allowance' }>>)
    | { readonly keptCardBecause: 'network-open' | 'outside-words' }
    | undefined
  >;
  /**
   * Where this capability came from, set only on a definition the host built
   * for a running extension (`buildExtensionDefinitions`, DOR-2685).
   *
   * A core capability never declares one: {@link composeRegistry} refuses a
   * core domain that does, so no core action can pass itself off as an
   * extension's, and the field reaching the catalog always means what it says.
   */
  source?: CapabilitySource;
  /**
   * Execute the capability against the injected dependencies, returning PLAIN
   * typed output (see the module-level "result-wrapping seam" note — transport
   * adapters own envelope shaping; redaction stays here).
   *
   * @param deps - The boot-time service-dependency bag.
   * @param input - The validated input (already parsed against {@link input}).
   * @param context - Who is calling and what the tier gate already decided about
   *   this exact call. Most handlers ignore it; a handler that runs its own
   *   confirmation flow reads `context.approval` so a person who has ALREADY
   *   approved this invocation at the choke point is not asked a second time.
   * @returns The plain typed output.
   */
  invoke(
    deps: CapabilityDeps,
    input: z.infer<In>,
    context: CapabilityHandlerContext
  ): Promise<z.infer<Out>>;
}

/**
 * Declare a capability, type-checking that its `invoke` handler consumes and
 * produces exactly what its `input`/`output` schemas describe, then erasing the
 * schema generics to the shared array-element type so a domain can collect a
 * homogeneous `CapabilityDefinition[]`.
 *
 * The single `as unknown as` cast is confined here (mirroring the phase-1
 * `defineOperatorTool` / `defineMarketplaceTool` helpers): it bridges the
 * contravariance between a specific handler input and the erased base, while
 * every call site keeps full type-checking of the schema/handler pairing.
 *
 * @template In - The Zod input schema type (inferred from `spec.input`).
 * @template Out - The Zod output schema type (inferred from `spec.output`).
 * @param spec - The fully-typed capability declaration.
 * @returns The type-erased definition for a registry array.
 */
export function defineCapability<In extends z.ZodType, Out extends z.ZodType>(
  spec: CapabilityDefinition<In, Out>
): CapabilityDefinition {
  return spec as unknown as CapabilityDefinition;
}

/**
 * A service domain's contribution to the registry: its name (the id prefix and
 * OpenAPI tag) and the capabilities it owns.
 */
export interface CapabilityDomain {
  /** Domain name — the `${domain}` id prefix, e.g. `operator`, `marketplace`. */
  name: string;
  /** The capabilities this domain declares. */
  capabilities: readonly CapabilityDefinition[];
  /**
   * Optional startup assertion that the composed dependency bag carries the
   * service handles this domain's capabilities need. Called once by
   * {@link composeRegistry} after structural validation, so a registry composed
   * with a domain's capabilities but missing that domain's deps fails fast at
   * boot with a clear error — never on first invoke.
   *
   * @param deps - The boot-time dependency bag the registry captured.
   * @throws If a required dependency is absent.
   */
  assertDeps?(deps: CapabilityDeps): void;
}

/**
 * A capability handler outcome that must surface to the MCP client as an `isError` result. Carries
 * the plain payload the handler produced (already the structured `{ error, code, ... }` shape) so
 * the transport adapter re-wraps it verbatim.
 *
 * A capability's `invoke` throws this (via {@link unwrapMcpEnvelope}) instead of
 * returning it, so the registry's plain-data contract holds while the exact
 * error payload and the `isError` flag are preserved for the wire.
 */
export class CapabilityToolError extends Error {
  /**
   * Wrap an error payload a capability handler returned.
   *
   * @param payload - The plain error payload the handler produced.
   */
  constructor(public readonly payload: unknown) {
    super('Capability invocation returned an error result.');
    this.name = 'CapabilityToolError';
  }
}

/**
 * A capability result that is plain text, not JSON: the MCP adapters emit it as
 * the one text block, word for word, as a hand tool that answered with text did
 * (`get_extension_api`'s reference, C9b). A class, as {@link CapabilityToolError}
 * is one, so no wire payload can claim to be one.
 */
export class CapabilityTextResult {
  /**
   * Wrap the text a capability answers with.
   *
   * @param text - The text, emitted as it is.
   */
  constructor(readonly text: string) {}
}

/**
 * The MCP text-content envelope a hand-written tool handler returns: one or
 * more text blocks carrying the JSON-encoded payload, flagged on failure.
 */
export interface McpTextEnvelope {
  /** One or more text blocks carrying the JSON-encoded payload. */
  content: { type: 'text'; text: string }[];
  /** Set by the handler on failure paths. */
  isError?: boolean;
}

/**
 * Unwrap a handler's MCP text envelope to its plain JSON payload: the first
 * text block, parsed. A flagged envelope throws a {@link CapabilityToolError}
 * carrying that payload, so the transport reproduces the `isError` envelope.
 * Here, in the port, so any domain's capability can wrap its own handlers.
 *
 * @param envelope - The handler's MCP text-content result.
 * @returns The plain JSON payload (success path).
 * @throws {CapabilityToolError} When the envelope is flagged `isError`.
 */
export function unwrapMcpEnvelope(envelope: McpTextEnvelope): unknown {
  const payload = JSON.parse(envelope.content[0].text) as unknown;
  if (envelope.isError) throw new CapabilityToolError(payload);
  return payload;
}

/**
 * The refusal for a page cursor a list can't go on from (`INVALID_CURSOR`,
 * answered `400` with `INVALID_CURSOR_DETAIL` from `@dorkos/shared/paging`):
 * never read as the first page.
 */
export function invalidCursor(): CapabilityToolError {
  return new CapabilityToolError({
    code: 'INVALID_CURSOR',
    error: 'That cursor was not given by this list. Leave it out to start again.',
  });
}

/**
 * Whether an error is the refusal {@link invalidCursor} makes, for a hand
 * route to answer it as the mount does.
 *
 * @param error - What was thrown.
 */
export function isInvalidCursor(error: unknown): boolean {
  return (
    error instanceof CapabilityToolError &&
    (error.payload as { code?: unknown } | null)?.code === 'INVALID_CURSOR'
  );
}

/** Seal server state a confirm-first hold binds (`ConfirmFirstSheet.heldState`), for a handler to compare. */
/** `HoldForConfirmation` is what a `tryFirst` handler throws to hold its own call (`try-first.ts`). */
export { HoldForConfirmation, sealHeldState } from './declarations/held-state.js';
export { decisionAuthorityOf } from './context/decision-authority-pass.js';
export { spaceOwnerOf } from './context/passes/space-owner-pass.js';
/** The calling chat, from its verified agent token: the one check `chat-turn` and record-pr run. */
export { callerChatOf } from './context/caller-chat.js';
/** Who is calling, from a genuine caller pass: for a hook the gate runs before the handler. */
export { callerContext, callerKeyOf } from './context/caller.js';
export type { RoomAuthor } from './context/room-author.js';
/** The one-way digest an agent token is stored under: a verified agent's binding (amendment 16). */
export { agentCredentialDigest } from './context/caller-binding.js';

/**
 * One refusal a moved hand route answered on its own (DOR-4978, "own refusal sentences"): the
 * status, problem code and sentence it sent, word for word, and when, for the API document.
 */
interface OwnRefusal {
  /** The status the hand route answered; it must be `code`'s own status on the shared list. */
  readonly status: CapabilityHttpErrorStatus;
  /** The problem code the hand route answered. */
  readonly code: ProblemCode;
  /** The hand route's sentence, word for word. */
  readonly detail: string;
  /** When it is answered: "no source has that name". */
  readonly when: string;
}

/** A capability's own refusals, by the tool code its handler throws (upper case). */
export type OwnRefusalTable = Readonly<Record<Uppercase<string>, OwnRefusal>>;

/** What {@link ownRefusals} hands back: the declaration, and the one way to throw from it. */
export interface OwnRefusals<T extends OwnRefusalTable> {
  /** The capability's `httpErrors`: one status per entry, each with its sentences in `says`. */
  readonly httpErrors: Readonly<Partial<Record<CapabilityHttpErrorStatus, CapabilityHttpError>>>;
  /**
   * The refusal for `invoke` to throw.
   *
   * @param key - Which entry of the table.
   */
  refuse(key: keyof T & string): CapabilityToolError;
}

/**
 * Declare a moved hand route's own refusals once, beside its capability (DOR-4978).
 *
 * A hand route answered `problem(c, 'not_found', { detail: '…' })` itself. On the mount the
 * handler throws `refusals.refuse('SOURCE_NOT_FOUND')`, and the dispatcher answers the status, code
 * and sentence the table declares for that key, on the REST path and on `/invoke` alike. It is a
 * thin layer over `httpErrors.says` (`declarations/refusal-sentences.ts`), so the mount, the API
 * document and compose read it as any declared sentence: compose refuses a key not in upper case
 * and a code whose status is not the one declared. Over MCP the refusal is
 * `{ error: <the sentence>, code: <the key> }`. It decides nothing about the caller.
 *
 * @param table - Every refusal, by the tool code the handler throws. A literal, so `refuse` takes
 *   only its keys.
 * @returns The `httpErrors` to declare and the `refuse` to throw with. Spread `httpErrors` beside
 *   any other the capability documents, never under the same status.
 */
export function ownRefusals<const T extends OwnRefusalTable>(table: T): OwnRefusals<T> {
  const byStatus = new Map<CapabilityHttpErrorStatus, [string, OwnRefusal][]>();
  for (const [key, refusal] of Object.entries(table) as [string, OwnRefusal][]) {
    byStatus.set(refusal.status, [...(byStatus.get(refusal.status) ?? []), [key, refusal]]);
  }
  const httpErrors = Object.fromEntries(
    [...byStatus].map(([status, entries]) => [
      status,
      {
        description: entries.map(([, r]) => `\`${r.code}\`: ${r.when}.`).join(' '),
        says: Object.fromEntries(
          entries.map(([key, r]) => [key, { code: r.code, detail: r.detail }])
        ),
      } satisfies CapabilityHttpError,
    ])
  );
  return {
    httpErrors,
    refuse: (key) =>
      new CapabilityToolError({ code: key, error: (table[key] as OwnRefusal).detail }),
  };
}
