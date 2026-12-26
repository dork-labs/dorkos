/**
 * What a call carries into the capability registry and what a handler is handed:
 * the invocation context a surface supplies, the preflight's result, the hand tools'
 * reach, and the handler's context. Moved out of `registry.ts` (which re-exports
 * them) so that file stays under the line limit; types only.
 *
 * @module services/core/capabilities/context/invocation-context
 */
import type { CapabilityRequestFacts } from './request-facts.js';
import type { KeyWrites } from '../../../../lib/program-reach/key-writes.js';
import type { SeatScope } from '../../../../lib/program-reach/program-reach.js';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import type { McpServerId } from '@dorkos/shared/capabilities';
import type { ApprovalServiceAction, ApprovalSubject } from '@dorkos/shared/approval-schemas';
import type { AgentIdentity } from '../../agent-identity/agent-identity-service.js';
import type { ApprovalRetryChannel, GrantedApproval } from '../tier-enforcement.js';
import type { PersonCaller, TrustedCaller } from '../trusted-caller.js';
import type { SpendPreflight } from '../spend-permission.js';
import type { GateMember } from '../../member-checks/member-gate.js';
import type { ServerPrincipalProof } from '../../connections-lease/index.js';
import type { WireComputerProof } from '../wire/wire-proof.js';
import type { ToolsPortOutcome } from '@dorkos/shared/tools-port';
import type { CapabilityAuthorityBindingProof } from '../../../connectors/principal/capability-authority-binding.js';

/**
 * Call one inner DorkOS tool as the same caller, on the same run (spec
 * `computer-side-starts-alone` §5.11). A refusal is an `ok: false` outcome.
 */
export type ToolSubCall = (tool: string, input: unknown) => Promise<ToolsPortOutcome>;

/**
 * One session turn's live facts, frozen when the in-session server reads them for a call:
 * whether its chat is set to Full and held to a ceiling, and, for `session_start`, the runtime
 * the chat runs on, the mode its turn really runs at, and whether the chat is set to never ask.
 */
type SessionTurnFacts = Readonly<{
  chosenFull: boolean;
  ceilinged: boolean;
  runtime?: string;
  runningMode?: string;
  neverAsks?: boolean;
}>;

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
   * The tools the calling agent's runtime is not shown yet (the C12 groups, and compaction on
   * a runtime that cannot compact). Set only by the loopback tools port, from its caller. Such
   * a tool is not callable (security M3), so a tool that reaches another by name
   * (`request_permission`) reads one of these as a tool that does not exist. A tool a person
   * Blocked is not here: asking past Blocked is what `request_permission` is for (spec
   * `agent-permissions` D8, D15). Informational, never an authorization.
   */
  runtimeHiddenToolNames?: ReadonlySet<string>;
  /**
   * The invoking session's turn runs right now at a level where the status reads run unasked
   * (Never ask, Ask first, Accept edits: DOR-3971, DOR-4601), set only by the in-session server
   * from the live session. It only narrows what a read returns, never what may run, so a handler
   * that hands back words a stranger may have chosen leaves them out.
   */
  narrowedReads?: true;
  /**
   * The invoking session's turn, as the in-session server read it from the live session for
   * this one call: whether its chat is set to Full, and whether it runs held to a ceiling.
   * Set only by the in-session server, frozen, never from input; absent everywhere else,
   * where absence means not Full and is read as asking (Security S2, C9b).
   */
  sessionTurnFacts?: SessionTurnFacts;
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
   * Whose seats bound this caller's chat reads: a program key with `own`
   * reach, or a peer on `/mcp`, unless an agent token resolved to a live
   * agent (spec `send-to-an-agent` §8.7, DOR-5325). Set only by the HTTP
   * dispatcher and the outside MCP server, from what the server verified.
   * Every chat read asks it through the reader (`readerFor`), and the
   * registry refuses a chat capability past the caller's seats.
   */
  seatScope?: SeatScope;
  /**
   * What the program's key behind this call may change, by its level; absent
   * for any other caller, a live agent included. Set by the same two doors as
   * {@link seatScope}. It stands apart from the caller (`callerPass`) because a
   * retry with an approval token names no caller, and must still meet it.
   */
  keyWrites?: KeyWrites;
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
   * The tools port's door to this call's inner tools, bound to the same caller
   * and run (§5.11). Only the port sets it; each inner call is gated on its own.
   */
  subCall?: ToolSubCall;
  /** The outer call's id, on an inner call the tools port made; never from a request. */
  subCallOf?: string;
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
   * Server-set, never part of an input: the door an agent's call came through when it was not
   * its MCP tools, for the audit row's surface. Only the agent-shell connector capabilities set
   * it, on the call they make for the agent (DOR-5645).
   */
  auditSurface?: 'flow-cli';
  /**
   * Server-set, never part of an input: the agent computer a call came from over its proven
   * channel (W12), minted by the home's call server from the connection and the computer's
   * record (`wire/wire-proof.ts`). The gate applies the wire table to it and names the computer
   * in the audit. A value that is not a minted proof is refused.
   */
  wireComputer?: WireComputerProof;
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
   * Set by the registry, never by a caller: the permission the gate decided this call on was not
   * Allowed (an Ask, or a turn's hold), so the call came through a card, or would have. The gate's
   * own view, read where a handler must know it (`session_start`'s unnamed Full, Security S2).
   */
  permissionAsked?: true;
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
  /** See {@link CapabilityInvocationContext.runtimeHiddenToolNames}. */
  runtimeHiddenToolNames?: ReadonlySet<string>;
  /** See {@link CapabilityInvocationContext.narrowedReads}. */
  narrowedReads?: true;
  /** See {@link CapabilityInvocationContext.sessionTurnFacts}. Only on the in-session server. */
  sessionTurnFacts?: SessionTurnFacts;
  /** See {@link CapabilityInvocationContext.request}. */
  request?: CapabilityRequestFacts;
  /** See {@link CapabilityInvocationContext.space}. Always set by `registry.invoke`. */
  space?: SpaceInCall;
  /**
   * Who the caller is as a member of the space, as the member gate answered for this
   * call: the directory's member, or `'outside'` for a non-member a private space
   * passes on (spec `member-checks` §7.2). Server-made, never from a caller; absent
   * where the gate does not run (an agent computer). No handler reads its level: a
   * moved owner check asks `memberMay` about a named action.
   */
  member?: GateMember;
  /** Process-authenticated caller resolved by the server boundary. */
  /** See {@link CapabilityInvocationContext.mcpServer}. */
  mcpServer?: McpServerId;
  serverPrincipal?: ServerPrincipalProof;
  /** Abort only this capability call. */
  signal?: AbortSignal;
  /** See {@link CapabilityInvocationContext.subCall}. */
  subCall?: ToolSubCall;
  /** The outer call's id, on an inner call the tools port made; never from a request. */
  subCallOf?: string;
  /** Authenticated live authority established before approval and invocation. */
  preflight?: CapabilityPreflightResult;
  /** Verified program-selected agent; absent for runtime and public MCP callers. */
  connectorAgentId?: string;
  /** Server-known connector entry surface used only for immutable usage attribution. */
  connectorSurface?: 'mcp' | 'rest' | 'cli';
  /** See {@link CapabilityInvocationContext.auditSurface}. */
  auditSurface?: 'flow-cli';
  /** See {@link CapabilityInvocationContext.wireComputer}. Only a proof the home minted. */
  wireComputer?: WireComputerProof;
}
