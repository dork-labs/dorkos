/**
 * Registry composition and catalog serialization for the Capability Registry
 * (spec `capability-registry`, task 2.1).
 *
 * {@link composeRegistry} folds every domain's capabilities into one immutable
 * runtime registry at boot, throwing on any structural conflict (duplicate ids,
 * duplicate surface names, misfiled ids) so an ambiguous surface can never
 * reach production. The registry captures the boot-time dependency bag and can
 * validate-and-invoke a capability by id or emit the serializable
 * {@link CapabilityCatalog} the self-description surfaces consume.
 *
 * The core is frozen at boot. On top of it sits one live layer: a running
 * extension may {@link CapabilityRegistry.contribute | contribute} tools while
 * it runs and remove them when it stops (DOR-2685). That layer lives in its own
 * reserved namespace (`ext_<id>`), is checked against the same claim tables as
 * the core, and is reached through the same gate.
 *
 * @module services/core/capabilities/registry
 */
import { assertNarrowDeclarations } from './declarations/narrow-declarations.js';
import { requireConfirmation } from './declarations/confirm-first.js';
import {
  SPACE_NOT_FOUND,
  spaceInCall,
  type CapabilityRequestFacts,
} from './context/request-facts.js';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import { assertHttpSurface } from './input-projection.js';
import { runAsAgent } from '../../audit/audit-trail.js';
import {
  EXTENSION_TOOL_UNAVAILABLE_CODE,
  EXTENSION_TOOL_UNAVAILABLE_MESSAGE,
  isExtensionCapabilityId,
  type CapabilityCatalog,
  type McpServerId,
  type SerializedCapability,
} from '@dorkos/shared/capabilities';

import type {
  CapabilityDefinition,
  CapabilityDeps,
  CapabilityDomain,
} from './capability-definition.js';
import type { ApprovalServiceAction, ApprovalSubject } from '@dorkos/shared/approval-schemas';
import type { AgentIdentity } from '../agent-identity/agent-identity-service.js';
import {
  CapabilityGateRefusal,
  type ApprovalRetryChannel,
  type GrantedApproval,
} from './tier-enforcement.js';
import { assertCallerProofs, type PersonCaller, type TrustedCaller } from './trusted-caller.js';
import { personReadsPastArea } from './context/person-read.js';
import { callerBarContext } from './context/owner-authority.js';
import { notify } from './context/notify-observer.js';
import { connectorGateFacts, resolveCallPermission } from './permission-enforcement.js';
import { principalTurnOf } from './marked-turn-holds.js';
import { refuseSpend, spendPermission, type SpendPreflight } from './spend-permission.js';
import { agentComputerActionRefusal } from '../agent-computer/hub-owned.js';
import { preGateRefusal } from './pre-gate-refusals.js';
import { resolveApprovalSubject } from '../approvals/approval-subject.js';
import { escalateCall } from './declarations/escalation.js';
import { gateViewOf } from './declarations/gate-action.js';
import type { ServerPrincipalProof } from '../connections-lease/index.js';
import { isServerPrincipal } from '../../connectors/principal/server-principal.js';
import {
  isCapabilityAuthorityBinding,
  type CapabilityAuthorityBindingProof,
} from '../../connectors/principal/capability-authority-binding.js';
import { CapabilityToolError } from './mcp-envelope.js';
import { withOutsideWordsReason } from './marked-turn-holds.js';
import {
  buildExtensionDefinitions,
  checkExtensionContribution,
  EXTENSION_DOMAIN_PREFIX,
  EXTENSION_TOOLS_AREA,
  type ExtensionContribution,
} from './extension-contribution.js';
import { markAfterDorkosTool } from './dorkos-tool-reads.js';
import { createPackageReviewContinuations } from './package-review/continuation.js';
import { computeCatalogVersion } from './catalog/version.js';
import { NO_SERVICES, refuseServiceOff, runningCatalog } from './declarations/requires.js';
export { computeCatalogVersion } from './catalog/version.js';
import { serializeCapability } from './catalog/serialize.js';
export { serializeCapability } from './catalog/serialize.js';

/**
 * What a transport adapter supplies to {@link CapabilityRegistry.invoke}.
 *
 * Threaded from whichever surface received the call (the invoke route, an MCP
 * server, an app route) down to the registry, which is the single choke point
 * every surface funnels through — so the tier gate runs once, here, and
 * attribution is recorded once, here, rather than duplicated into every adapter.
 *
 * Note what this interface does NOT carry: a granted approval. That is the
 * registry's OWN conclusion, produced by the gate it runs, and a caller supplying
 * it would be handing the handler a person's consent nobody gave. Handlers read
 * it off {@link CapabilityHandlerContext} instead.
 */
export interface CapabilityInvocationContext {
  /**
   * The agent behind this call, when one presented a resolved identity token.
   * `undefined` means the human operator or an unattributed client, which is
   * the normal case and does not change whether the gate runs — the capability's
   * TIER decides that (see `tier-enforcement.ts`).
   */
  identity?: AgentIdentity;
  /**
   * Whether the caller claimed to be a machine AT ALL — resolved or not.
   *
   * The wider question than {@link identity}, and a different one: that field
   * answers "WHICH agent is this", which needs a token that verified; this
   * answers "is a machine calling", which a token that did NOT verify still
   * says. It is the same fact `lib/http/agent-identity-header.ts` exposes as
   * `presentsAgentIdentity`, threaded here so the two HTTP surfaces
   * (`routes/capabilities-invoke.ts`, `routes/mcp.ts`) can state it — an
   * in-process surface resolves its caller structurally and leaves it absent.
   *
   * **It exists because absent {@link identity} was doing double duty.** A
   * revoked or expired agent presents a token that resolves to nothing, so it
   * arrived as "nobody this surface could name" — indistinguishable from the
   * person at the keyboard, whom `room-capabilities.ts` answers with the install
   * owner when login is off. That made `post_to_room` write as the operator and
   * `read_room_history` read the operator's rooms (DOR-1361). It changes no tier
   * decision: the gate deliberately never keys on whether a caller identified
   * itself, and an unidentified caller already gets the anonymous ceiling.
   */
  agentIdentityPresented?: boolean;
  /**
   * Proof that this caller may decide approvals, and may therefore act without
   * one — the single, unforgeable way past the gate. Only `trusted-caller.ts` can
   * mint it, and only from the same check that guards the decide endpoint.
   *
   * Supplying this together with {@link identity} is a contradiction and is
   * refused; see the module TSDoc of `trusted-caller.ts`.
   */
  trusted?: TrustedCaller;
  /**
   * Proof that the caller is a person, minted only by `personCaller` from the
   * request's facts. A person-only capability (`surfaces.http.audience:
   * 'person'`) refuses any call without it or {@link trusted}, whatever surface
   * it came through: the generic HTTP doors, MCP, a `request_permission`
   * re-invocation. Opens no other door; the gate still runs.
   */
  person?: PersonCaller;
  /**
   * The approval token the caller presented on a retry, when it presented one.
   *
   * It travels beside the input rather than inside it, because the approval binds
   * to a hash of the input and a token carried as an input field would change the
   * very hash it is checked against.
   */
  approvalToken?: string;
  /**
   * Which channel a retry should carry its approval token on, so the gate's
   * instructions name the right field for the surface the call arrived on.
   *
   * Defaults to `http-header`, correct for every HTTP surface. An MCP adapter
   * MUST pass `mcp-argument`, or it will tell a model to set a header it has no
   * way to set.
   */
  retryChannel?: ApprovalRetryChannel;
  /**
   * Set only by the `request_permission` handler, on its own re-invocation of the
   * action the agent asked for: the agent is deliberately asking past a Blocked
   * permission, with this reason (spec `agent-permissions` D8). Forwarded to the
   * gate and nowhere else. No surface reads it off the wire; each builds this
   * context field by field.
   */
  blockedRequest?: { reason: string };
  /**
   * The signed-in PERSON behind this call, when login is on and the surface
   * verified one — a session cookie or a per-user API key.
   *
   * It exists because "no agent identity" is not the same fact as "the owner".
   * A capability that acts on somebody's own data (the rooms domain reads and
   * writes rooms scoped to one member) has to know WHICH person is asking, and
   * the honest answers are three, not two: an agent, a named person, or nobody
   * this surface could name. Resolving the third case to the owner is how an
   * invited user's API key came to read the owner's direct messages.
   *
   * Absent when login is off — where there is genuinely nothing to tell a local
   * program from the person at the keyboard (the documented DOR-505 residual) —
   * and absent on any surface that verifies no person. Informational, never an
   * authorization: it says who the caller is, not what they may do.
   */
  userId?: string;
  /**
   * The session the call was made FROM, when the surface has one — the
   * in-session `dorkos` server sets it from the live session (connector
   * capabilities default their session-scoped actions to it). The external
   * `/mcp` and HTTP surfaces have no invoking session and leave it absent, so a
   * handler that needs one must then be told explicitly. An adapter fact like
   * {@link identity}: informational, never an authorization.
   */
  sessionId?: string;
  /**
   * The working directory that session runs in, when the surface has one.
   *
   * Set beside {@link sessionId} and by the same surface, for handlers that must
   * record WHERE a session lives rather than merely which one it is — a sign-in
   * that outlives the process has to be resumable in the right directory after a
   * restart has taken the live session with it (DOR-981). Informational, never an
   * authorization: it says where the caller is, not what it may do.
   */
  cwd?: string;
  /**
   * Every id the invoking chat's turn levels may be kept under: its canonical
   * id and the one it started with, which differ until the first turn's rekey.
   * Set only by the in-session server, for the tasks tools' marks and levels
   * (C9a). Informational, never an authorization.
   */
  turnSessionIds?: readonly string[];
  /**
   * The invoking session's turn runs right now at a level where the status reads run unasked
   * (Never ask, Ask first, Accept edits: DOR-3971, DOR-4601), set only by the in-session server
   * from the live session. It only narrows what a read returns, never what may run, so a handler
   * that hands back words a stranger may have chosen leaves them out.
   */
  narrowedReads?: true;
  /**
   * What the server worked out about the HTTP request this call arrived on
   * (`capabilityRequestFacts` in `routes/capability-dispatch.ts`): whether the caller clears the owner bar,
   * proves the owner in person, and is at this computer with no program key.
   * Never a header, so no cookie or key reaches a handler. Set by the HTTP
   * dispatcher (`routes/capability-dispatch.ts`), so on a capability's own
   * REST path, `POST /api/capabilities/{id}/invoke` and `dorkos call`; absent
   * on MCP, in-session and in-process calls, where a handler that needs it
   * fails closed. Never logged or returned; the gate never reads it.
   */
  request?: CapabilityRequestFacts;
  /**
   * The space this call acts in (spec `member-checks` §5, M8). Set by
   * `registry.invoke` itself on every call, from the one builder
   * (`spaceInCall`); a value a caller puts here is dropped before anything
   * reads the context, preflight included.
   */
  space?: SpaceInCall;
  /**
   * A person's confirmation of a confirm-first call (`confirmFirst`), minted
   * only by the HTTP mount once their step-up passed (`personConfirmed`), for
   * one capability and one input, spent on use. Opaque; no surface reads it
   * off the wire.
   */
  confirmed?: unknown;
  /** Process-authenticated caller resolved by a server-owned boundary. */
  /**
   * Which MCP server's tool list this call arrived through, set by the MCP
   * projections; absent on HTTP and the CLI. Informational: it decides no
   * tier. The request tool uses it to reach only actions this same surface
   * lists (spec `agent-permissions` D8).
   */
  mcpServer?: McpServerId;
  serverPrincipal?: ServerPrincipalProof;
  /** Abort only this capability call; never reused as a turn-lifetime signal. */
  signal?: AbortSignal;
  /**
   * Stable agent deliberately selected by a verified program connector route.
   *
   * This is server-derived adapter context, never part of a public capability
   * input and never forwarded by an MCP projection. Runtime principals already
   * carry their canonical agent and therefore cannot set it.
   */
  connectorAgentId?: string;
  /** Server-known connector entry surface used only for immutable usage attribution. */
  connectorSurface?: 'mcp' | 'rest' | 'cli';
  /**
   * The hand-registered tools the calling MCP server built, handed on only to a
   * `forwardsApproval` capability (the request tool). See {@link HandToolReach}.
   */
  handTools?: HandToolReach;
}

/** Live domain authorization resolved between parsing and tier approval. */
export interface CapabilityPreflightResult {
  /** Process-authenticated binding over authority, target, and parsed input. */
  readonly authorityBinding: CapabilityAuthorityBindingProof;
  /**
   * What a connected-app action would do, for its approval card (DOR-2504).
   * Built by the preflight from the stored records it just checked, so the
   * card's app, account and action are the server's, never the caller's.
   */
  readonly approvalServiceAction?: ApprovalServiceAction;
  /**
   * Whether this connected-app action reaches people outside the team or cannot be undone
   * (DOR-3683): a send, an event change or a new event with invitees, any destructive action. Read by the preflight
   * from the stored operation and the validated arguments. A turn that read an outsider's words
   * asks a person before one even at Full; absent counts as yes.
   */
  readonly outward?: boolean;
  /**
   * Set when the call is a paid app action an agent runs (DOR-4204 PR 2): the
   * monthly limit's answer. `refuse` is refused with no card, `ask` raises a
   * card at every level, `run` changes nothing.
   */
  readonly spend?: SpendPreflight;
}

/**
 * The hand-registered MCP tools one MCP server built, reachable by the request
 * tool (`permissions.request_access`) even when a Blocked permission left them
 * out of the list the agent sees (spec `agent-permissions` D8).
 *
 * Built by the two servers that register hand tools (claude-code's in-session
 * server and the external `/mcp` server) and handed only to the request tool.
 * `request` runs the tool through the same tier gate a direct call does, marked
 * as a deliberate request past Blocked, so the person is asked about exactly
 * this tool and these arguments.
 */
export interface HandToolReach {
  /** Whether this server built a hand-registered tool by this bare name. */
  has(name: string): boolean;
  /**
   * Run one hand-registered tool as a request past Blocked.
   *
   * @param name - The bare tool name.
   * @param args - The exact arguments the agent would call it with.
   * @param options - Who is asking, why, and the token a retry presents.
   * @returns The tool's own result.
   * @throws {CapabilityGateRefusal} When the gate did not let it run (a card was
   *   raised, or it was refused), so the in-session hold can wait on it.
   */
  request(
    name: string,
    args: Record<string, unknown>,
    options: { identity: AgentIdentity; reason: string; approvalToken?: string }
  ): Promise<unknown>;
}

/**
 * What a capability's handler receives — who is calling, and what the gate
 * already concluded about this exact call.
 *
 * Deliberately a different type from {@link CapabilityInvocationContext}: the
 * fields a caller may SUPPLY and the fields a handler may TRUST are not the same
 * set, and collapsing them is how a shared, memoized adapter context once
 * forwarded an `approval` the gate never granted.
 */
export interface CapabilityHandlerContext {
  /** The agent behind this call, when one presented a resolved identity token. */
  identity?: AgentIdentity;
  /**
   * Whether a machine claimed this call at all, resolved or not. See
   * {@link CapabilityInvocationContext.agentIdentityPresented} — a handler that
   * resolves the caller to a domain principal must refuse when this holds and
   * {@link identity} does not, rather than reading the pair as "no agent".
   */
  agentIdentityPresented?: boolean;
  /**
   * The signed-in person behind this call, when the surface verified one. See
   * {@link CapabilityInvocationContext.userId} for why its ABSENCE is a distinct
   * fact from "the owner" and must be treated as one.
   */
  userId?: string;
  /**
   * The approval the tier gate spent to let this call through, when the call was
   * gated (`destructive` tier) and a person granted it.
   *
   * Set by the registry, never by a caller. A capability whose handler runs its
   * own confirmation flow treats this as consent already given for this exact
   * invocation, so the operator answers one card instead of two.
   */
  approval?: GrantedApproval;
  /**
   * For a capability with `describeApprovalChange`: the description the gate
   * computed and let through, which is exactly the text the person approved
   * when an approval was spent (DOR-2696). Set by the registry, never by a
   * caller. A handler that acts on what the card showed acts on THIS text
   * rather than reading the state again, which could have moved since.
   */
  approvedChange?: string;
  /**
   * What this call acts on, as the gate named it for the card (DOR-1929). Set
   * by the registry, never by a caller; the audit row for a capability with an
   * `auditAction` names it, as the hand-registered gate's rows did.
   */
  subject?: ApprovalSubject;
  /**
   * The approval token the caller presented, handed to the handler only for a
   * capability that declares `forwardsApproval` (the request tool), which passes
   * it on to the action it asked for. Every other handler never sees a token.
   */
  approvalToken?: string;
  /**
   * The retry channel the surface asked for, handed on with
   * {@link approvalToken} and only to a `forwardsApproval` capability, so the
   * action it re-invokes tells the caller to retry the way it can.
   */
  retryChannel?: ApprovalRetryChannel;
  /**
   * Present when the caller proved it may decide approvals. A handler running its
   * own confirmation flow treats this exactly like {@link approval}: the person
   * whose consent that flow would go and fetch is the one already calling.
   */
  trusted?: TrustedCaller;
  /**
   * The invoking session, when the call arrived through a surface that has one
   * (the in-session `dorkos` server). Resumable flows may bind to this verified
   * session; it is absent on external `/mcp` and ordinary HTTP surfaces.
   */
  sessionId?: string;
  /**
   * Set by the registry, never by a caller: this `observe` call ran past an
   * area a person Blocked for agents on the person's own REST-path proof
   * (DOR-4978), so the audit records it as that person's read.
   */
  personRead?: 'rest-proof';
  /**
   * That session's working directory, when the surface carries one — for a
   * handler that must record WHERE the caller is, not merely which session it
   * is. The managed-MCP sign-in stores it on its flow so a token that lands after
   * a restart still resumes the agent in the right place (DOR-981).
   */
  cwd?: string;
  /** See {@link CapabilityInvocationContext.turnSessionIds}. */
  turnSessionIds?: readonly string[];
  /** See {@link CapabilityInvocationContext.narrowedReads}. */
  narrowedReads?: true;
  /** See {@link CapabilityInvocationContext.request}. */
  request?: CapabilityRequestFacts;
  /** See {@link CapabilityInvocationContext.space}. Always set by `registry.invoke`. */
  space?: SpaceInCall;
  /** Process-authenticated caller resolved by the server boundary. */
  /** See {@link CapabilityInvocationContext.mcpServer}. */
  mcpServer?: McpServerId;
  serverPrincipal?: ServerPrincipalProof;
  /** Abort only this capability call. */
  signal?: AbortSignal;
  /** Authenticated live authority established before approval and invocation. */
  preflight?: CapabilityPreflightResult;
  /** Verified program-selected agent; absent for runtime and public MCP callers. */
  connectorAgentId?: string;
  /** Server-known connector entry surface used only for immutable usage attribution. */
  connectorSurface?: 'mcp' | 'rest' | 'cli';
  /** The calling server's hand-registered tools; only the request tool receives it. */
  handTools?: HandToolReach;
}

/**
 * Observer invoked after each capability invocation, for attribution and audit.
 *
 * Kept as an injected hook rather than a direct `ActivityService` dependency so
 * this module stays domain-free (see the module TSDoc on the dependency-free
 * spine). Boot wires it to the Activity feed; tests can assert on it directly.
 * It must never throw — {@link composeRegistry} does not guard the call site
 * beyond swallowing rejections, and an audit failure must not fail the call.
 */
export type CapabilityInvocationObserver = (event: {
  /** The capability that ran. */
  capability: CapabilityDefinition;
  /** The context the handler was invoked with. */
  context: CapabilityHandlerContext;
  /** Whether the handler completed without throwing. */
  ok: boolean;
  /**
   * For a person's read past an area Blocked for agents: the sign-in or
   * address the audit groups its rows by (DOR-4978). Opaque, and never in the
   * handler's context.
   */
  readGroup?: string;
  /**
   * What the handler threw, when it did. Lets the observer tell a refusal the
   * request tool passed on (a card raised, a request held back by its limits)
   * from a real failure.
   */
  error?: unknown;
}) => void;

/**
 * What {@link CapabilityRegistry.contribute} answers: a handle to take the
 * tools away again, or the reason nothing was added.
 */
export type ContributeResult =
  | {
      ok: true;
      /**
       * Take this contribution's tools away again. Idempotent: a second call,
       * or a call after the same owner contributed afresh, changes nothing.
       */
      remove(): void;
    }
  | { ok: false; reason: string };

/**
 * The runtime registry produced by {@link composeRegistry}: a frozen core plus
 * a live extension layer. Holds the composed capabilities plus the boot-time
 * dependency bag, and exposes lookup, validated invocation, and catalog
 * serialization.
 */
export interface CapabilityRegistry {
  /**
   * Every registered capability: the core in registration order, then each
   * live extension contribution in contribution order. A frozen array, rebuilt
   * only when a contribution is added or removed.
   */
  readonly capabilities: readonly CapabilityDefinition[];
  /**
   * Look up a capability by its `${domain}.${verb}` id.
   *
   * @param id - The capability id.
   * @returns The definition, or `undefined` if none is registered under `id`.
   */
  get(id: string): CapabilityDefinition | undefined;
  /**
   * The services this server runs, from the one fact boot hands in
   * (`CapabilityDeps.runningServices`); empty when none was handed in. Every
   * projection reads it through `capabilityRuns` (C9b).
   */
  runningServices?(): typeof NO_SERVICES;
  /**
   * Validate `input` against the capability's schema, ENFORCE ITS PERMISSION
   * TIER, invoke its handler with the captured dependency bag, and return the
   * plain typed output (see the result-wrapping seam note in
   * `capability-definition.ts`).
   *
   * The gate is inside this method rather than in front of it (DOR-467). It used
   * to sit in each transport adapter, which meant a surface was gated exactly as
   * long as somebody remembered to gate it — and one did not: the legacy
   * marketplace routes reached an uninstall with no tier check at all, which is
   * the path the seeded skill pack taught agents. A new adapter now inherits the
   * gate by calling this method, and the only way past it is a
   * {@link TrustedCaller}, which no wire payload can mint.
   *
   * @param id - The capability id to invoke.
   * @param input - Raw input; parsed against the capability's `input` schema.
   * @param context - Optional request-scoped context: who is calling, any
   *   approval token they presented, and whether they proved they may decide
   *   approvals. Omitting it invokes as an unidentified, untrusted caller — which
   *   is gated, because the TIER decides that, not the identity.
   * @returns The capability's plain output.
   * @throws A {@link CapabilityToolError} saying the tool is not available right
   *   now when `id` is in the extension namespace but not registered (its
   *   extension stopped or is restarting); if no other capability is registered
   *   under `id`; if `input` fails schema
   *   validation (a `ZodError`); if the context carries both a trusted marker and
   *   an agent identity; or, when the gate (tier and permission together) does
   *   not allow the call, a {@link CapabilityGateRefusal} carrying the payload to
   *   return to the caller.
   */
  invoke(id: string, input: unknown, context?: CapabilityInvocationContext): Promise<unknown>;
  /**
   * Produce the serializable catalog: every capability with its Zod schemas
   * converted to JSON Schema, a fresh `generatedAt`, and a stable
   * `catalogVersion` content hash.
   *
   * @returns The catalog snapshot.
   */
  catalog(): CapabilityCatalog;
  /**
   * Add one running extension's tools. Never throws: anything wrong comes back
   * as a refusal the caller reports on the extension.
   *
   * Refused, with nothing added, when the contribution is malformed, when its
   * owner already has a live contribution (remove that first — nothing is ever
   * replaced), or when any of its ids or MCP tool names is already claimed by
   * the core or by another contribution. All of one extension's tools are
   * added, or none are.
   *
   * @param contribution - The extension id, display name and tool specs.
   * @returns A handle whose `remove()` takes the tools away, or the refusal.
   */
  contribute(contribution: ExtensionContribution): ContributeResult;
  /**
   * Hear about every successful contribute and remove.
   *
   * @param listener - Called with the new surface version, a monotonically
   *   increasing integer, after each change. A listener that throws is logged
   *   and ignored.
   * @returns A function that stops the listener.
   */
  onChange(listener: (version: number) => void): () => void;
}

/**
 * Compose one immutable {@link CapabilityRegistry} from the given domains,
 * capturing `deps` for invocation.
 *
 * Throws at startup — before any request is served — on any structural
 * conflict, so an ambiguous or misfiled surface fails the boot rather than
 * silently shadowing another:
 *
 * - a capability id that does not begin with its owning domain's name;
 * - a duplicate capability id across domains;
 * - a duplicate MCP tool name, CLI verb (+ optional subcommand), or HTTP
 *   method+path across any two capabilities;
 * - a domain named in the extension namespace (`ext_…`), or a capability that
 *   claims an extension `source` — both are the live layer's alone.
 *
 * @param domains - The service domains contributing capabilities.
 * @param deps - The boot-time service-dependency bag captured by the registry.
 * @param onInvocation - Optional observer called after every invocation, for
 *   attribution and audit. Omitted in tests and in the docs-only composer.
 * @param spaceOf - The space builder `invoke` calls on every call
 *   ({@link spaceInCall}). Item 15's routes add the input that names a team
 *   space; a test hands one that cannot resolve a space.
 * @returns The frozen, ready-to-serve registry. Its core never changes; only
 *   the extension layer does, through `contribute`.
 * @throws If any of the structural conflicts above is detected.
 */
export function composeRegistry(
  domains: readonly CapabilityDomain[],
  deps: CapabilityDeps,
  onInvocation?: CapabilityInvocationObserver,
  spaceOf: () => SpaceInCall | null = spaceInCall
): CapabilityRegistry {
  const packageReviews = createPackageReviewContinuations();
  const byId = new Map<string, CapabilityDefinition>();
  const mcpToolNames = new Map<string, string>();
  const cliVerbs = new Map<string, string>();
  const httpRoutes = new Map<string, string>();

  const claim = (table: Map<string, string>, key: string, id: string, label: string): void => {
    const existing = table.get(key);
    if (existing !== undefined) {
      throw new Error(
        `Capability registry: duplicate ${label} "${key}" declared by both "${existing}" and "${id}".`
      );
    }
    table.set(key, id);
  };

  for (const domain of domains) {
    if (domain.name.startsWith(EXTENSION_DOMAIN_PREFIX)) {
      throw new Error(
        `Capability registry: domain "${domain.name}" uses the "${EXTENSION_DOMAIN_PREFIX}" prefix, which is reserved for extension tools.`
      );
    }
    for (const capability of domain.capabilities) {
      const { id, surfaces } = capability;
      if (capability.source !== undefined) {
        throw new Error(
          `Capability registry: core capability "${id}" declares a source; only extension tools carry one.`
        );
      }

      // A cancel window or Wi-Fi reach lets a call skip a protection; only the
      // reviewed ids may declare one (`declarations/narrow-declarations.ts`).
      assertNarrowDeclarations(capability);
      if (!id.startsWith(`${domain.name}.`)) {
        throw new Error(
          `Capability registry: id "${id}" must be prefixed with its domain name "${domain.name}." (declared in domain "${domain.name}").`
        );
      }
      if (byId.has(id)) {
        throw new Error(`Capability registry: duplicate capability id "${id}".`);
      }
      byId.set(id, capability);

      if (surfaces.mcp) {
        claim(mcpToolNames, surfaces.mcp.toolName, id, 'MCP tool name');
      }
      if (surfaces.cli) {
        const key = surfaces.cli.subcommand
          ? `${surfaces.cli.verb} ${surfaces.cli.subcommand}`
          : surfaces.cli.verb;
        claim(cliVerbs, key, id, 'CLI verb');
      }
      if (surfaces.http) {
        assertHttpSurface(capability);
        claim(
          httpRoutes,
          `${surfaces.http.method.toUpperCase()} ${surfaces.http.path}`,
          id,
          'HTTP route'
        );
      }
    }
  }

  // Structural validation passed; now let each domain assert its own deps are
  // present so a registry composed with a domain's capabilities but missing that
  // domain's service handles fails fast at boot (spec `capability-registry`,
  // task 2.3), not on the first invoke.
  for (const domain of domains) {
    domain.assertDeps?.(deps);
  }

  const core: readonly CapabilityDefinition[] = Object.freeze(
    domains.flatMap((domain) => [...domain.capabilities])
  );

  // The live extension layer (DOR-2685). Kept apart from the core tables so a
  // contribution can be checked against both and removed without ever touching
  // a core claim. Map insertion order is contribution order.
  const contributions = new Map<string, readonly CapabilityDefinition[]>();
  const extensionById = new Map<string, CapabilityDefinition>();
  const extensionToolNames = new Set<string>();
  const listeners = new Set<(version: number) => void>();
  let capabilities = core;
  let surfaceVersion = 0;

  // The JSON-Schema serialization and the content hash are computed lazily and
  // reused until the capability list changes (spec §Performance — "catalog
  // serialization cached by content hash"). A contribute or remove drops the
  // cache, and the hash is recomputed from the whole list, so removing a
  // contribution returns `catalogVersion` to exactly what it was before. Only
  // `generatedAt` is refreshed per read, which keeps the timestamp honest.
  let serializedCache: { capabilities: SerializedCapability[]; catalogVersion: string } | undefined;

  const lookup = (id: string): CapabilityDefinition | undefined =>
    byId.get(id) ?? extensionById.get(id);

  /** Rebuild the live list, drop the catalog cache, and tell every listener. */
  const changed = (): void => {
    capabilities = Object.freeze([...core, ...[...contributions.values()].flat()]);
    serializedCache = undefined;
    surfaceVersion += 1;
    const version = surfaceVersion;
    for (const listener of [...listeners]) {
      try {
        listener(version);
      } catch (err) {
        deps.logger.warn('[capabilities] a registry change listener threw', {
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  const contribute = (contribution: ExtensionContribution): ContributeResult => {
    const checked = checkExtensionContribution(contribution);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    const { owner, displayName } = checked.value;
    if (contributions.has(owner)) {
      return { ok: false, reason: `${displayName} already has tools registered` };
    }
    const definitions = Object.freeze(
      buildExtensionDefinitions(checked.value, EXTENSION_TOOLS_AREA)
    );
    // Check every claim before adding anything, so a refusal leaves the
    // registry exactly as it was: all of one extension's tools, or none.
    // While the id and tool-name rules hold, an extension's names cannot clash
    // with another extension's (the mapping is injective) and its ids cannot
    // clash with the core's (the `ext_` prefix is reserved); a core MCP tool
    // name, which is free-form, can. Every table is still consulted, so that
    // loosening a rule later fails closed instead of shadowing a tool.
    for (const definition of definitions) {
      if (lookup(definition.id)) {
        return { ok: false, reason: `"${definition.id}" is already registered` };
      }
      const toolName = definition.surfaces.mcp!.toolName;
      if (mcpToolNames.has(toolName) || extensionToolNames.has(toolName)) {
        return { ok: false, reason: `the tool name "${toolName}" is already taken` };
      }
    }
    for (const definition of definitions) {
      extensionById.set(definition.id, definition);
      extensionToolNames.add(definition.surfaces.mcp!.toolName);
    }
    contributions.set(owner, definitions);
    changed();

    let removed = false;
    return {
      ok: true,
      remove() {
        // Once only: the same owner may have contributed afresh since, and a
        // second call on this handle must never take that newer one away.
        if (removed) return;
        removed = true;
        contributions.delete(owner);
        for (const definition of definitions) {
          extensionById.delete(definition.id);
          extensionToolNames.delete(definition.surfaces.mcp!.toolName);
        }
        changed();
      },
    };
  };

  const registry: CapabilityRegistry = {
    get capabilities() {
      return capabilities;
    },
    get(id) {
      return lookup(id);
    },
    runningServices: () => deps.runningServices?.() ?? NO_SERVICES,
    contribute,
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async invoke(id, input, context) {
      // The space, from the one builder on every call; never the caller's (member-checks §5.2).
      // A named space that cannot be resolved is refused, never answered as private.
      const space = spaceOf();
      if (!space) throw new CapabilityToolError(SPACE_NOT_FOUND);
      // Gated by its old tool name when it declares one, for every consumer below (C9a).
      const capability = gateViewOf(lookup(id));
      if (!capability) {
        // A tool from a stopped or restarting extension is a normal moment,
        // not a wiring bug: an agent may still hold a tool list built while it
        // ran. Answer the way any tool error answers, so the agent reads why.
        if (isExtensionCapabilityId(id)) {
          throw new CapabilityToolError({
            error: EXTENSION_TOOL_UNAVAILABLE_MESSAGE,
            code: EXTENSION_TOOL_UNAVAILABLE_CODE,
          });
        }
        throw new Error(`Capability registry: no capability registered for id "${id}".`);
      }
      // What only the hub may do on an agent computer, and every action nobody
      // there could approve, is refused first, trusted callers included
      // (`agent-computer/hub-owned.ts`).
      const sealed = agentComputerActionRefusal(capability);
      if (sealed) throw new CapabilityGateRefusal({ outcome: 'denied', payload: sealed });
      // A service it needs is not running here: one named refusal, after the
      // hub's own, before anything else is decided (C9b, `declarations/requires.ts`).
      refuseServiceOff(capability, deps.runningServices?.());
      const supplied: CapabilityInvocationContext = { ...context, space };

      // The caller's proofs: a genuine trusted marker, never beside an agent
      // identity, and a person's proof for a person-only capability
      // (ADR 261123-170830), here inside the one gate so no door goes around it.
      assertCallerProofs(id, capability, supplied);
      // Behind a caller bar only with the mount's proof, or as the token's own chat (DOR-3040).
      const barContext = await callerBarContext(capability, supplied, deps);

      if (supplied.serverPrincipal !== undefined && !isServerPrincipal(supplied.serverPrincipal)) {
        throw new Error(
          `Capability registry: "${id}" was invoked with an unauthenticated server principal.`
        );
      }

      // Parse ONCE, then gate on exactly the value that will execute — defaults
      // applied, unknown keys stripped. The approval binds to a hash of this
      // value, so hashing anything else (the raw body, or a re-parse) would make
      // the binding cover something other than what runs.
      const parsed = capability.input.parse(input);
      // Before the gate, so no level, card or saved "Always allow" reaches it
      // (DOR-4060). A trusted caller is the person at the app, never an agent.
      const early = supplied.trusted
        ? null
        : preGateRefusal(capability, parsed, {
            ...(supplied.sessionId ? { sessionId: supplied.sessionId } : {}),
            ...(supplied.cwd ? { cwd: supplied.cwd } : {}),
            ...(supplied.identity ? { agentPath: supplied.identity.agentPath } : {}),
          });
      if (early) throw new CapabilityGateRefusal({ outcome: 'denied', payload: early });

      // Always a real object, so a handler can read `context.approval` without
      // guarding for an absent context on every call site. The invoking session
      // id and its directory are adapter facts that ride through on either branch.
      // `agentIdentityPresented` rides on BOTH branches, the trusted one
      // included: a trusted marker and an agent identity are already refused as
      // a contradiction above, so on that branch this can only be false — and
      // forwarding it anyway is what keeps "the handler sees what the surface
      // saw" true without a second rule about when it does not.
      const surface = {
        ...(supplied.agentIdentityPresented ? { agentIdentityPresented: true } : {}),
        ...(supplied.userId ? { userId: supplied.userId } : {}),
        ...(supplied.sessionId ? { sessionId: supplied.sessionId } : {}),
        ...(supplied.cwd ? { cwd: supplied.cwd } : {}),
        ...(supplied.narrowedReads ? { narrowedReads: true as const } : {}),
        ...(supplied.turnSessionIds ? { turnSessionIds: supplied.turnSessionIds } : {}),
        ...(supplied.request ? { request: supplied.request } : {}),
        space,
        ...(supplied.serverPrincipal ? { serverPrincipal: supplied.serverPrincipal } : {}),
        ...(supplied.mcpServer ? { mcpServer: supplied.mcpServer } : {}),
        ...(supplied.signal ? { signal: supplied.signal } : {}),
        ...(supplied.connectorAgentId ? { connectorAgentId: supplied.connectorAgentId } : {}),
        ...(supplied.connectorSurface ? { connectorSurface: supplied.connectorSurface } : {}),
        ...barContext,
      };
      let rememberPackageReview: ReturnType<typeof packageReviews.gate>['remember'] | undefined;
      const invocationContext: CapabilityHandlerContext = supplied.trusted
        ? { trusted: supplied.trusted, ...surface }
        : { ...(supplied.identity ? { identity: supplied.identity } : {}), ...surface };

      const preflight = capability.preflight
        ? await capability.preflight(deps, parsed, supplied)
        : undefined;
      if (preflight && !isCapabilityAuthorityBinding(preflight.authorityBinding)) {
        throw new Error(
          `Capability registry: "${id}" preflight returned an unauthenticated authority binding.`
        );
      }
      if (preflight) invocationContext.preflight = preflight;
      // Past the monthly limit, or on an outsider-marked turn: refused, no card.
      if (!supplied.trusted) refuseSpend(preflight?.spend);
      const spendAsk =
        !supplied.trusted && preflight?.spend?.kind === 'ask' ? preflight.spend : undefined;
      const spendAsks = spendAsk !== undefined;
      // Only the request tool forwards a token, to the action it asks for; see
      // `CapabilityDefinition.forwardsApproval`.
      if (capability.forwardsApproval) {
        if (supplied.approvalToken) invocationContext.approvalToken = supplied.approvalToken;
        if (supplied.retryChannel) invocationContext.retryChannel = supplied.retryChannel;
        if (supplied.handTools) invocationContext.handTools = supplied.handTools;
      }

      // An eligible destructive connected-app call waits out a cancel window
      // instead of raising a card (spec `trusted-by-default-flip` §5.6). It
      // runs only if nobody cancels, on a `hold` approval bound to the
      // preflight's authority; a cancel throws, and nothing runs.
      const windowed =
        preflight && !spendAsks && !supplied.approvalToken && capability.cancelWindow
          ? await capability.cancelWindow(deps, parsed, supplied, preflight)
          : undefined;
      const cancelWindow = typeof windowed === 'function' ? windowed : undefined;
      if (cancelWindow) invocationContext.approval = await cancelWindow();
      // Kept to the card for one reason only, which the card says (DOR-3242).
      const keptCardBecause = spendAsks
        ? ('spend' as const)
        : typeof windowed === 'object'
          ? windowed.keptCardBecause
          : undefined;
      const serviceAction =
        preflight?.approvalServiceAction && keptCardBecause
          ? {
              ...preflight.approvalServiceAction,
              keptCardBecause,
              ...(spendAsk ? { spend: spendAsk.card } : {}),
            }
          : preflight?.approvalServiceAction;

      // Existing trusted callers retain their ordinary bypass. A capability with
      // live preflight always reaches the tier gate, so destructive connector
      // execution still consumes a bound approval even for a trusted operator.
      if (!cancelWindow && (!supplied.trusted || preflight)) {
        // The permission, resolved fresh for THIS call (spec `agent-permissions`
        // D6). A trusted caller is a person, whom no agent permission governs, so
        // it passes `null` and the tier alone decides, exactly as before.
        const resolved = supplied.trusted
          ? null
          : await resolveCallPermission({
              action: capability,
              input: parsed,
              ...(supplied.identity ? { identity: supplied.identity } : {}),
              ...(supplied.sessionId ? { sessionId: supplied.sessionId } : {}),
              ...principalTurnOf(supplied.serverPrincipal),
              ...connectorGateFacts(preflight),
            });
        // The person's own read on a capability's REST path passes an area a
        // person Blocked for agents, and only that (DOR-4978, `personReadsPastArea`).
        const personRead = personReadsPastArea(capability, supplied, resolved);
        if (personRead) invocationContext.personRead = 'rest-proof';
        const areaPermission = personRead ? null : resolved;
        // Arguments that reach an action of their own are decided as it, exactly
        // where the hand-registered gate asks (DOR-3703), and what would change,
        // read from what is there now, for the card and the approval's binding
        // (DOR-2328, `describeApprovalChange`). Both in `declarations/escalation.ts`.
        const escalated = await escalateCall(deps, capability, parsed, areaPermission, supplied);
        const { change } = escalated;
        // A paid run that must ask does so at every level (DOR-4204 PR 2).
        const permission = spendAsks ? spendPermission(escalated.permission) : escalated.permission;
        // Named here rather than in the gate, which is synchronous (DOR-1929):
        // an action that can raise a card and declares its subject gets a card
        // that says WHICH thing it is about.
        const subject = await resolveApprovalSubject(capability.approvalSubject, parsed);
        const { decision, remember } = packageReviews.gate({
          // A read raises no card by its tier; a paid one that must ask does.
          action:
            spendAsks && escalated.action.tier === 'observe'
              ? { ...escalated.action, tier: 'act' }
              : escalated.action,
          input: parsed,
          permission,
          ...(subject ? { subject } : {}),
          ...(change !== undefined ? { change } : {}),
          ...(supplied.identity ? { identity: supplied.identity } : {}),
          ...(supplied.approvalToken ? { approvalToken: supplied.approvalToken } : {}),
          retryChannel: supplied.retryChannel ?? 'http-header',
          // Where a verdict decided after the in-session hold gave up should be
          // delivered (spec `approval-verdict-delivery`). The surface facts the
          // adapter already forwards, handed on as a delivery ADDRESS — the gate
          // reads nothing in it to decide anything. A sessionless surface (the
          // external `/mcp` server, HTTP) supplies none, which is exactly the set
          // with nowhere to deliver to.
          ...(supplied.sessionId
            ? {
                requestingSession: {
                  sessionId: supplied.sessionId,
                  ...(supplied.cwd ? { cwd: supplied.cwd } : {}),
                },
              }
            : {}),
          ...(preflight ? { connectorAuthority: preflight.authorityBinding.approvalScope } : {}),
          // A card the turn's outside words raised says so, unless it names a reason (DOR-3969).
          ...(serviceAction
            ? {
                serviceAction: withOutsideWordsReason(serviceAction, permission?.forOutsideWords),
              }
            : {}),
          // So the agent reads that it costs money, not only "set to ask" (DOR-4447).
          // `only` when nothing but the spend limit would raise this card: a read
          // (Ask lets reads through), or an `act` call its permission does not ask
          // about, and never a turn whose outside words would ask anyway. Only then
          // can a limit stop the asking.
          ...(spendAsk
            ? {
                spendAsk: {
                  reason: spendAsk.reason,
                  only:
                    !resolved?.forOutsideWords &&
                    (capability.tier === 'observe' ||
                      (capability.tier === 'act' && resolved?.state !== 'ask')),
                },
              }
            : {}),
          ...(supplied.blockedRequest ? { blockedRequest: supplied.blockedRequest } : {}),
        });
        escalated.note(decision);
        if (decision.outcome !== 'allowed') throw new CapabilityGateRefusal(decision);
        if (decision.approval) invocationContext.approval = decision.approval;
        if (subject) invocationContext.subject = subject;
        rememberPackageReview = remember;
        if (change !== undefined) invocationContext.approvedChange = change;
      }

      // A confirm-first call runs only once the person confirmed it (ADR 261125-114705, decision 4).
      requireConfirmation(capability, parsed, supplied.confirmed, deps, invocationContext);

      // Run as the caller (spec `audit-trail` PR2): an identified agent's call
      // runs inside its own audit scope, so a write the capability makes further
      // down names the agent, never the person whose message started the turn.
      // A tool that hands an agent someone else's text marks the turn it ran in (DOR-3969). A
      // person's call on the HTTP API or the CLI names no agent's turn, so it marks nothing.
      const byAgent = supplied.mcpServer !== undefined || invocationContext.identity !== undefined;
      const run = async () => {
        const result = await runAsAgent(
          invocationContext.identity,
          supplied.sessionId,
          () => capability.invoke(deps, parsed, invocationContext),
          { inSession: supplied.mcpServer === 'in-session' }
        );
        rememberPackageReview?.(result, invocationContext.approval);
        if (byAgent) markAfterDorkosTool(capability.id, invocationContext, result);
        return result;
      };

      // Reads with nobody named stay silent: there is nothing to attribute and a
      // read changes nothing. Every other call reaches the observer, identified
      // or not. A `destructive` one always did — the tier gate deliberately does
      // NOT audit an `allowed` call, so skipping it left an irreversible action
      // that RAN with an `approval_required` line and then silence. An
      // unidentified `act` now does too, because trusted-by-default makes it the
      // common case; the observer sends it to the audit log rather than the feed.
      // A person's read past a Blocked area is the exception: it is recorded (DOR-4978).
      const unnamed = !invocationContext.identity && !invocationContext.personRead;
      const silent = unnamed && capability.tier === 'observe';
      if (!onInvocation || silent) return run();

      // Report the outcome either way: a failed attempt by a named agent is
      // exactly as interesting to an audit trail as a successful one.
      try {
        const result = await run();
        notify(onInvocation, capability, invocationContext, supplied, true);
        return result;
      } catch (err) {
        notify(onInvocation, capability, invocationContext, supplied, false, err);
        throw err;
      }
    },
    catalog() {
      if (!serializedCache) {
        // One entry that cannot be serialized is left out and logged rather
        // than throwing the whole catalog for everyone. `contribute` already
        // refuses an extension schema that cannot render; this is the second
        // wall, so no future entry can take discovery down either.
        const serialized = capabilities.flatMap((capability) => {
          try {
            return [serializeCapability(capability)];
          } catch (err) {
            deps.logger.error('[capabilities] a capability could not be serialized; left out', {
              capabilityId: capability.id,
              err: err instanceof Error ? err.message : String(err),
            });
            return [];
          }
        });
        serializedCache = {
          capabilities: serialized,
          catalogVersion: computeCatalogVersion(serialized),
        };
      }
      // A capability whose service is not running here is not in the catalog (C9b).
      return runningCatalog(serializedCache, capabilities, deps.runningServices?.());
    },
  };

  return Object.freeze(registry);
}
