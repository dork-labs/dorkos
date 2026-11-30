/**
 * The tier gate for hand-registered MCP tools (DOR-468).
 *
 * ## Where this sits
 *
 * The Capability Registry gates itself: the tier check lives inside
 * `registry.invoke`, so any surface reaching a capability inherits it (DOR-467).
 * The 47 hand-registered MCP tools do not go through the registry — they are
 * `tool()` definitions and `server.registerTool()` calls with their own handlers —
 * so they need a choke point of their own. This is it, and there is exactly one per
 * server:
 *
 * - {@link gateHandRegisteredMcpTools} wraps the in-session `dorkos` server's tool
 *   array, in `runtimes/claude-code/mcp-tools/index.ts`.
 * - {@link gatedToolRegistrar} wraps the external `/mcp` server's registrar, in
 *   `core/mcp-server.ts`.
 *
 * Both call the same {@link enforceCapabilityTier} the registry calls. This is
 * deliberately NOT a second enforcement implementation: a tool presents itself to
 * the existing gate as a {@link GatedAction} (`tier-enforcement.ts`), which is the
 * four fields that gate actually reads. `__tests__/gate-bypass-scan.test.ts` pins
 * who may call `enforceCapabilityTier(`, so a third path cannot appear unnoticed.
 *
 * ## Why the wrapper is at the composition root, not at each handler
 *
 * A gate written into 47 handlers twice over is a gate somebody forgets on the
 * 48th. Wrapping the whole tool set in one place means a new tool is gated by
 * construction, and the lookup is eager: {@link gatedActionForMcpTool} throws for a
 * tool with no declared tier, at SERVER BUILD time. A tool added without a tier
 * therefore breaks every session immediately, rather than running ungated until
 * somebody reads the table.
 *
 * The external registrar is typed rather than merely conventional, and it took a
 * second attempt to make that sentence true. The per-domain `register*Tools`
 * functions take a {@link ToolRegistrar}, which is BRANDED: a raw `McpServer` does
 * not satisfy it and will not compile. The unbranded first version was structural,
 * so passing the real server compiled, passed every test, and quietly ungated 20
 * tools. Read the {@link ToolRegistrar} TSDoc before touching that type.
 *
 * ## What is audited
 *
 * Every attempt this gate REFUSES or parks for approval is written to Activity,
 * through the same observer the registry uses. Every `act` or `destructive` call
 * it ALLOWS is recorded in the audit log once its handler returns, as
 * `mcp.<tool name>` with the outcome the handler reported and, when the tool
 * declares an approval subject, what it acted on ({@link invokeAudited}, spec
 * `audit-trail` PR2). Arguments are never recorded. `observe` calls are not
 * recorded: a read changes nothing.
 *
 * The handler also runs inside the CALLER's audit scope (`services/audit/audit-context.ts`),
 * so a write it makes further down — a config change, a package install — names
 * the agent that called the tool, never the person whose message started the
 * turn.
 *
 * ## The retry argument, which is the thing most likely to be missed
 *
 * A `destructive` tool must ADVERTISE the `approvalToken` argument, on every server
 * it appears on. The MCP SDK parses a tool call against the advertised input schema
 * before the handler runs, so an unadvertised argument is stripped on the way in:
 * the gate would tell the model "retry with this token", the model would send it,
 * the token would evaporate, and the gate would ask again. Forever. The field is
 * added here from {@link approvalTokenArgument}, the same one-key definition the
 * registry projection uses, so the two cannot drift.
 *
 * The token rides BESIDE the input, never inside it: the approval binds to a hash
 * of the arguments, and a token carried as an argument would change the very hash
 * it is checked against. {@link splitApprovalToken} takes it back off before the
 * hash is computed, and the handler never sees it.
 *
 * ## These tools HOLD in-session too, when there is a session (DOR-1930)
 *
 * The registry path has been able to HOLD a destructive call inline while a
 * person decides, and resume it in the same turn, since DOR-939
 * (`capabilities/capability-approval-hold.ts`). This path could not, and the gap
 * was scoped out rather than missed: wiring the hold here means threading the
 * live session's event queue into this choke point, which the external `/mcp`
 * server — the other caller — has no session for.
 *
 * That scope-out WAS the bug. An operator approved four `mesh_unregister` cards
 * and the requesting agent was never told, because these two tools were the ones
 * still on the poll flow: the call returned `approval_required`, the turn ended,
 * and nothing ever said a person had answered. The human became the message bus.
 *
 * The seam is now optional rather than absent. {@link gateHandRegisteredMcpTools}
 * takes a hold; with one, a FRESH destructive ask waits for the decision and
 * resumes in the same turn. Without one — the external `/mcp` server, the
 * introspection stub, a hermetic test — the poll payload is returned exactly as
 * before, which is what makes this additive rather than a behavior change for
 * every caller.
 *
 * Why holding rather than delivering the verdict afterwards: the answer arrives
 * as the tool call's own RETURN VALUE. A tool result is not user text, so a
 * crafted approval can never be read as the operator's words — the prompt-
 * injection surface a steer or an injected message would open does not exist on
 * this path. `message-dispatcher.ts` refuses a steer into a turn parked on an
 * interaction for exactly that reason.
 *
 * ## What a tier does not do
 *
 * It decides whether a call needs a person's approval. It does not constrain what
 * the arguments may contain, and this module makes no claim about that. See
 * `mcp-tool-tiers.ts`.
 *
 * @module services/core/mcp-tool-gate
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import type { ApprovalOrigin, ApprovalSubject } from '@dorkos/shared/approval-schemas';

import type { AgentIdentity } from './agent-identity/agent-identity-service.js';
import { resolveApprovalSubject, type ApprovalRequestingSession } from './approvals/index.js';
import { agentComputerActionRefusal, memberGateRuns } from './agent-computer/hub-owned.js';
import { capabilityCaller, memberGate } from './member-checks/member-gate.js';
import { preGateRefusal } from './capabilities/pre-gate-refusals.js';
import {
  approvalNoLongerValid,
  awaitCapabilityApproval,
  canRaiseApproval,
  resolveCallPermission,
  SPACE_NOT_FOUND,
  spaceInCall,
  type CapabilityApprovalHold,
  type HandToolReach,
} from './capabilities/index.js';
import { approvalTokenArgument } from './capabilities/mcp-projection.js';
import {
  CapabilityGateRefusal,
  enforceCapabilityTier,
  isFreshApprovalAsk,
  splitApprovalToken,
  type ApprovalRequiredPayload,
  type GatedAction,
  type TierEnforcementDecision,
} from './capabilities/tier-enforcement.js';
import { CapabilityToolError } from './capabilities/mcp-envelope.js';
import { gatedActionForMcpTool } from './mcp-tool-tiers.js';
import { runWithAuditActor } from '../audit/audit-context.js';
import { auditTrail, recordAudit, runAsAgent } from '../audit/audit-trail.js';
import { markAfterDorkosTool } from './capabilities/dorkos-tool-reads.js';

/**
 * The MCP text envelope the hand-registered handlers already return, reused here
 * so a gate result is shaped exactly like the result it replaces.
 *
 * A refusal is NOT `isError`. Needing a person's approval is a step in a protocol,
 * not a failure, and the registry path has always answered the same way.
 */
function textResult(payload: unknown): CallToolResult {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

/** One gated call, as {@link runGate} is asked to decide it. */
interface GateRun {
  /** The tool's tier declaration, from the shared table. */
  action: GatedAction;
  /** The arguments the SDK parsed for this call. */
  args: unknown;
  /** The calling agent, when the surface resolved one. */
  identity?: AgentIdentity;
  /**
   * The signed-in person behind the call and whether an agent token was presented, as the
   * same surface hands a capability (`CapabilityInvocationContext`), so the member gate
   * builds the same caller for a hand tool as for a capability (member-checks §6.2).
   */
  userId?: string;
  agentIdentityPresented?: boolean;
  /** Whether the caller can be told to open the approval panel (DOR-1570). */
  interactive: boolean;
  /** Which surface the call arrived over, recorded for an unattributed card. */
  origin: ApprovalOrigin;
  /**
   * A token to present INSTEAD of one carried in `args`.
   *
   * The resume path only (DOR-1930). It rides beside the input rather than
   * inside it, so the arguments hashed on the resume are the same bytes the
   * person approved.
   */
  approvalToken?: string;
  /**
   * The session this call arrived in, recorded on any approval the gate mints so
   * a verdict answered after the hold gave up can still reach it
   * (spec `approval-verdict-delivery`).
   *
   * These two tools are where the reported bug happened — an operator approved
   * four `mesh_unregister` cards past the cap and nothing ever told the agent —
   * so the row has to carry an address. Absent on the external `/mcp` server,
   * which has no session and therefore nowhere to deliver to.
   */
  requestingSession?: ApprovalRequestingSession;
  /**
   * Set only by `request_permission` reaching a hidden tool through
   * {@link HandToolReach}: the agent is asking past a Blocked permission on
   * purpose (spec `agent-permissions` D8). Never read off the wire.
   */
  blockedRequest?: { reason: string };
}

/**
 * What the gate concluded about one hand-registered tool call: either run the
 * handler with these arguments, or return this result instead.
 */
type GateOutcome =
  | {
      allowed: true;
      input: Record<string, unknown>;
      /** What the call acts on, when the tool declares an approval subject. */
      subject?: ApprovalSubject;
      /** The approval a person granted for this call, when a token was spent. */
      approvalId?: string;
      /** `'outside'` when the member gate passed on a non-member, for the audit line (§7.2). */
      member?: 'outside';
    }
  | {
      allowed: false;
      result: CallToolResult;
      /**
       * The approval this call just minted, when it minted one.
       *
       * Present only for a FRESH ask ({@link isFreshApprovalAsk}) — the one kind
       * of refusal a caller may wait on, because it is the one that created the
       * thing being waited for. An `awaiting_decision` echo of a card already on
       * screen, a ceiling denial, and a deny all leave this undefined and return
       * their payload unchanged.
       */
      fresh?: ApprovalRequiredPayload;
      /**
       * What the gate decided, for a caller that raises it as a refusal: the tier
       * gate's decision, or the member gate's refusal (member-checks §7.4), which
       * a caller raises as the capability's own refusal.
       */
      decision:
        | Extract<TierEnforcementDecision, { outcome: 'approval_required' | 'denied' }>
        | { outcome: 'member_refused'; payload: { error: string; code: string } };
      /**
       * The arguments this pass hashed, already split from any token.
       *
       * Handed back so a resume re-presents the SAME input rather than
       * reconstructing it — the approval binds to a hash of these, so rebuilding
       * them is the one way the person could approve one thing and another run.
       */
      input: unknown;
    };

/**
 * Run the tier gate for one hand-registered tool call.
 *
 * The arguments hashed into the approval are exactly the arguments the handler
 * will receive, minus the approval token. There is no second parse between this
 * check and the call, which is what makes the binding cover what actually runs —
 * the registry path has to assert schema parse-idempotence to get the same
 * property, because it parses once more on the way in.
 *
 * @param run - The action, its arguments, and the surface it arrived on.
 * @returns Whether to proceed, and with what.
 */
async function runGate(run: GateRun): Promise<GateOutcome> {
  const { action, args, identity, interactive, origin, requestingSession } = run;
  // What only the hub may do on an agent computer, and every action nobody there
  // could approve, answers at once (`agent-computer/hub-owned.ts`).
  const sealed = agentComputerActionRefusal(action);
  if (sealed) {
    const decision = { outcome: 'denied', payload: sealed } as const;
    return { allowed: false, result: textResult(sealed), decision, input: args };
  }
  // The member gate (member-checks §7.1, §7.4), once per hand-tool call, at the tool's
  // tier and area from the shared table, before anything a refused caller could learn
  // from. Not on an agent computer (§5.3). A refusal answers as a refused capability
  // does over MCP: an error result with the code and the sentence.
  let outside = false;
  if (memberGateRuns()) {
    const space = spaceInCall();
    const caller = capabilityCaller({
      ...(identity ? { identity } : {}),
      ...(run.agentIdentityPresented ? { agentIdentityPresented: true } : {}),
      ...(run.userId !== undefined ? { userId: run.userId } : {}),
      ...(requestingSession ? { sessionId: requestingSession.sessionId } : {}),
    });
    const gate = space
      ? memberGate(action, args, caller, space, (line) =>
          runAsAgent(identity, requestingSession?.sessionId, () => recordAudit(line), {
            inSession: origin === 'session',
          })
        )
      : ({ allowed: false, refusal: SPACE_NOT_FOUND } as const);
    if (!gate.allowed) {
      const payload = { error: gate.refusal.error, code: gate.refusal.code };
      return {
        allowed: false,
        result: { ...textResult(payload), isError: true },
        decision: { outcome: 'member_refused', payload },
        input: args,
      };
    }
    outside = gate.member === 'outside';
  }
  // Before the gate, so no level, card or saved "Always allow" reaches it (DOR-4060).
  const early = preGateRefusal(action, args, {
    ...(requestingSession ? { sessionId: requestingSession.sessionId } : {}),
    ...(requestingSession?.cwd ? { cwd: requestingSession.cwd } : {}),
    ...(identity ? { agentPath: identity.agentPath } : {}),
  });
  if (early) {
    const decision = { outcome: 'denied', payload: early } as const;
    return { allowed: false, result: textResult(early), decision, input: args };
  }
  // Only a tool that can raise a card advertises `approvalToken`, so only such a
  // call has one to lift off. Anything else passes its arguments through
  // untouched rather than silently losing a field that happens to share the name.
  const split = canRaiseApproval(action)
    ? splitApprovalToken(args)
    : { approvalToken: undefined, input: args };
  const input = split.input;
  // A token supplied out-of-band wins over one carried in the arguments. That is
  // the resume path (below), and carrying it beside the input rather than
  // spreading it back INTO the input is what keeps the hashed arguments byte
  // identical across the two passes — the person approves exactly what runs.
  const approvalToken = run.approvalToken ?? split.approvalToken;

  // Named HERE rather than inside the gate because every registry that can name
  // an id is async and `enforceCapabilityTier` is not (DOR-1929). This is the
  // same reason, and the same shape, as awaiting the identity above.
  const subject = await resolveApprovalSubject(action.approvalSubject, input);
  // The permission, resolved fresh for this call (spec `agent-permissions` D6).
  const resolved = await resolveCallPermission({
    action,
    input,
    ...(identity ? { identity } : {}),
    ...(requestingSession ? { sessionId: requestingSession.sessionId } : {}),
  });
  // No hand tool has arguments that reach an action of their own any more: the
  // tools that did are capabilities, decided by their `escalate` fields (C9a, C9b).
  const permission = resolved;

  const decision = enforceCapabilityTier({
    action,
    input,
    permission,
    ...(identity ? { identity } : {}),
    ...(approvalToken ? { approvalToken } : {}),
    ...(subject ? { subject } : {}),
    origin,
    // An MCP client cannot set an HTTP header on a tool call, so the retry
    // instructions must name the tool ARGUMENT this module advertises.
    retryChannel: 'mcp-argument',
    // Wording only — see `TierEnforcementRequest.interactive`. The in-session
    // server can be told to open the panel for the operator; the external
    // `/mcp` server has no session and no `control_ui`, and the two entry
    // points below are what already tell those apart.
    interactive,
    // Where to tell the answer if nobody is still holding for it. A delivery
    // address, never an authorization fact — see the field's own docblock.
    ...(requestingSession ? { requestingSession } : {}),
    ...(run.blockedRequest ? { blockedRequest: run.blockedRequest } : {}),
  });

  if (decision.outcome !== 'allowed') {
    const fresh =
      decision.outcome === 'approval_required' && isFreshApprovalAsk(decision.payload)
        ? decision.payload
        : undefined;
    return {
      allowed: false,
      result: textResult(decision.payload),
      decision,
      input,
      ...(fresh ? { fresh } : {}),
    };
  }
  return {
    allowed: true,
    input: (input ?? {}) as Record<string, unknown>,
    ...(subject ? { subject } : {}),
    ...(decision.approval?.via === 'approval' ? { approvalId: decision.approval.approvalId } : {}),
    ...(outside ? { member: 'outside' as const } : {}),
  };
}

/** Who made one gated call, for the audit log. */
interface AuditedCall {
  /** The tool's name, recorded as `mcp.<name>`. */
  name: string;
  /** The tool's tier declaration. */
  action: GatedAction;
  /** The calling agent, when the surface resolved one. */
  identity?: AgentIdentity;
  /**
   * Whether this surface must name the agent even with no identity. True in
   * session, where the scope otherwise inherited is the person who sent the
   * message, never the caller (see `services/audit/audit-context.ts`). False on the
   * external server, where the request's own scope already names the caller.
   */
  inSession: boolean;
  /** The session the call arrived in, when there is one. */
  sessionId?: string;
}

/**
 * Run an allowed call's handler inside its caller's audit scope, then record it.
 *
 * @param call - Who called which tool.
 * @param allowed - What the gate allowed: the call's subject, and the approval
 *   a spent token came from.
 * @param handler - The real handler.
 * @returns The handler's result, unchanged.
 */
async function invokeAudited(
  call: AuditedCall,
  allowed: { subject?: ApprovalSubject; approvalId?: string; member?: 'outside' },
  handler: () => Promise<CallToolResult>
): Promise<CallToolResult> {
  const { subject, approvalId, member } = allowed;
  // A tool that hands an agent someone else's text marks the turn it ran in (DOR-3969).
  const invoke = async (): Promise<CallToolResult> => {
    const result = await handler();
    const caller = {
      ...(call.sessionId ? { sessionId: call.sessionId } : {}),
      ...(call.identity ? { identity: call.identity } : {}),
    };
    markAfterDorkosTool(call.name, caller, result);
    return result;
  };
  const trail = auditTrail();
  const scope =
    trail && (call.identity || call.inSession)
      ? {
          actor: trail.accounts.forAgentIdentity(call.identity),
          surface: 'mcp' as const,
          ...(call.sessionId ? { sessionId: call.sessionId } : {}),
        }
      : undefined;
  const run = async (): Promise<CallToolResult> => {
    if (call.action.tier === 'observe') return invoke();
    const record = (outcome: 'ok' | 'failed', error?: string): void => {
      recordAudit({
        action: `mcp.${call.name}`,
        operation: call.action.tier === 'destructive' ? 'remove' : 'execute',
        target: subject ? { type: subject.kind, id: subject.id, name: subject.label } : null,
        outcome,
        ...(error ? { error } : {}),
        ...(approvalId ? { links: { approvalId } } : {}),
        ...(member ? { member } : {}),
        summary: `${outcome === 'ok' ? 'Ran' : 'Tried to run'} ${call.action.title}${
          subject ? ` on ${subject.label}` : ''
        }`,
      });
    };
    let result: CallToolResult;
    try {
      result = await invoke();
    } catch (err) {
      record('failed', err instanceof Error ? err.message : String(err));
      throw err;
    }
    record(result.isError ? 'failed' : 'ok');
    return result;
  };
  return scope ? runWithAuditActor(scope, run) : run();
}

/**
 * The abort signal of the tool call, when the SDK handed one over.
 *
 * Read defensively because `extra` is typed `unknown` here on purpose — this
 * module is deliberately outside the runtime-SDK confinement rule, so it cannot
 * import the SDK's own shape. A missing signal costs only that a mid-turn
 * interrupt no longer ends a hold early; it still ends at the cap.
 *
 * @param extra - The second argument the SDK passes a tool handler.
 * @returns The signal, or `undefined`.
 */
function abortSignalOf(extra: unknown): AbortSignal | undefined {
  if (!extra || typeof extra !== 'object' || !('signal' in extra)) return undefined;
  const signal = (extra as { signal?: unknown }).signal;
  return signal instanceof AbortSignal ? signal : undefined;
}

/** How {@link runGatedInSession} reaches the real handler, and what it may wait on. */
interface HandlerRun {
  /** Invokes the real handler with the gate-approved input. */
  invoke: (input: Record<string, unknown>) => Promise<CallToolResult>;
  /** The live session's hold seam, when this surface has one. */
  hold?: CapabilityApprovalHold;
  /** The SDK's second handler argument, read for an abort signal. */
  extra: unknown;
  /** Who is calling which tool, for the audit log. */
  audit: AuditedCall;
}

/**
 * Run one gated call, waiting for a person when there is a session to wait in.
 *
 * Four endings, and only the first is new:
 *
 * 1. **The person decides in time.** The gate is re-run with the granted token
 *    beside the input, so the SAME binding is checked and consumed that the
 *    person approved — never a second, unchecked path to the handler. A grant
 *    runs the tool and returns its real result; a denial returns the gate's
 *    refusal.
 * 2. **The cap runs out first** (`timeout`). The original `approval_required`
 *    payload is returned verbatim — the exact poll flow this replaces, so a hold
 *    is never worse than not holding. The card is still live and the token still
 *    works; whoever answers later reaches the agent through the out-of-band
 *    deliverer (`approvals/approval-verdict-delivery.ts`).
 * 3. **The approval stops being answerable while the call waits** (`expired`:
 *    the window closed, or the token was spent elsewhere). Returning the poll
 *    payload here told the agent to retry with a token that no longer worked and
 *    pointed it at a card nobody could answer, so this ending gets its own
 *    `approval_no_longer_valid` payload instead (DOR-1932). The hold KEEPS its
 *    delivery claim in that case, because it reports the ending itself.
 * 4. **No hold at all**, or a refusal that minted nothing fresh. Unchanged.
 *
 * The retry carries the token as an ARGUMENT because that is the channel this
 * module advertises (`approvalTokenArgument`); `splitApprovalToken` lifts it
 * back off before the input is hashed, so the token cannot change the hash it is
 * checked against.
 *
 * @param call - The action, its arguments, and the surface it arrived on.
 * @param run - The handler to invoke, plus the hold seam and the SDK's `extra`.
 * @returns The tool result to hand back to the model.
 */
async function runGatedInSession(call: GateRun, run: HandlerRun): Promise<CallToolResult> {
  const outcome = await runGate(call);
  if (outcome.allowed) {
    const { input } = outcome;
    return invokeAudited(run.audit, outcome, () => run.invoke(input));
  }
  if (!run.hold || !outcome.fresh) return outcome.result;

  const signal = abortSignalOf(run.extra);
  const decided = await awaitCapabilityApproval(
    { ...run.hold, ...(signal ? { signal } : {}) },
    outcome.fresh
  );
  // The window closed (or the token was spent elsewhere) while this call waited.
  // The poll payload is no longer true for that ending — there is no live card
  // left to answer and the token is dead — so returning it verbatim sent the
  // agent off to retry with something the sweep had just written off (DOR-1932).
  if (decided === 'expired') return textResult(approvalNoLongerValid(outcome.fresh));
  // `timeout` alone is not a failure — it IS the poll flow, and for this ending
  // every word of that payload is still true: the cap ran out rather than the
  // window, so the card is on the dashboard and the agent still holds a live token.
  if (decided !== 'granted' && decided !== 'denied') return outcome.result;

  // A full gate pass, not a shortcut around it. The token rides beside the SAME
  // input the first pass hashed, so the binding the person approved is the one
  // checked here — and a denial comes back as an ordinary refusal payload.
  //
  // "Goes through the gate" rather than "always spends the token": if the person
  // answered with "allow, and stop asking", the grant created a standing
  // permission, and the resume is allowed by THAT before the token is consulted.
  // The token then goes unspent, which is harmless — the permission already
  // licenses the action, and on this path the model never receives the token at
  // all. Shared with the registry path, not introduced here.
  const retried = await runGate({
    ...call,
    args: outcome.input,
    approvalToken: outcome.fresh.approvalToken,
  });
  if (!retried.allowed) return retried.result;
  const { input } = retried;
  return invokeAudited(run.audit, retried, () => run.invoke(input));
}

/**
 * The advertised input schema for a tool, with the approval-token argument added
 * when the tool is `destructive`.
 *
 * Deliberately NOT normalized the way a capability's shape is (DOR-2053). A
 * capability's arguments are parsed twice — once by the MCP SDK, then again by
 * `registry.invoke` against the capability's own schema — so a `.default(…)`
 * re-advertised as optional still gets filled in. A hand-registered tool is
 * parsed once and its handler receives whatever the SDK produced, so rewriting a
 * default here would trade a loud failure for a silent `undefined`. A
 * hand-registered tool must therefore not default an argument at all; apply the
 * fallback inside the handler, or define the tool as a capability. The drift
 * guard in `runtimes/claude-code/mcp-tools/__tests__/mcp-default-arguments.test.ts`
 * fails if one ever does.
 */
function gatedInputSchema(action: GatedAction, schema: z.ZodRawShape): z.ZodRawShape {
  return canRaiseApproval(action) ? { ...schema, ...approvalTokenArgument() } : schema;
}

/**
 * The structural shape of a Claude Agent SDK tool definition, as `tool()` returns
 * it.
 *
 * Declared structurally rather than imported, so this module stays outside the
 * runtime-SDK confinement rule (`@anthropic-ai/claude-agent-sdk` is banned outside
 * `services/runtimes/claude-code/`). It is a plain data object, so nothing is lost.
 */
export interface SdkMcpTool {
  /** The tool name the model calls. */
  name: string;
  /** The model-facing description. Carried through untouched; the gate never reads it. */
  description: string;
  /** The advertised input field map. */
  inputSchema: z.ZodRawShape;
  /**
   * MCP tool annotations, when the registering domain set any. Carried so a
   * definition can be rebuilt field for field (the in-session server re-runs each
   * gated tool through the SDK's `tool()` to attach its loading policy); dropping
   * it there would silently discard an annotation a domain had declared.
   */
  annotations?: ToolAnnotations;
  /**
   * The tool's implementation.
   *
   * Declared with method syntax deliberately: that makes the parameter check
   * bivariant, so this one interface can both ACCEPT a concrete tool (whose
   * handler takes its own narrow argument shape) and be RETURNED where the SDK
   * wants its own wider type. A property-style function would be contravariant
   * and could only do one of the two.
   */
  handler(args: Record<string, unknown>, extra: unknown): Promise<CallToolResult>;
}

/**
 * Put every hand-registered in-session tool behind the tier gate.
 *
 * Called once, on the whole tool array, in the in-session server's composition
 * root. Each tool's tier is resolved here — at build time — so a tool with no
 * declared tier throws before the server exists.
 *
 * @template T - The concrete SDK tool definition type, preserved on the way out.
 * @param tools - The hand-registered tool definitions to gate.
 * @param resolveContext - Resolves the calling agent for this session, awaited per
 *   call. Only the identity is read: the resolver memoizes ONE context per session,
 *   so reading anything else off it would forward a fact from one call into
 *   another. Omitted in tests and introspection paths, which gate as an
 *   unidentified caller — which is still gated, because the tier decides that.
 * @param hold - The live session's hold seam, when this server has one. With it,
 *   a fresh destructive ask waits for the operator and resumes in the same turn
 *   (DOR-1930); without it the poll payload is returned exactly as before.
 * @param resolveRequestingSession - Which session this server belongs to, read at
 *   CALL time for the same first-turn rekey reason every other per-call resolver
 *   in `mcp-tools/index.ts` is: a brand-new session gains its canonical id
 *   mid-first-turn, and an id captured at build time would address a session that
 *   no longer answers. What it returns is recorded on any approval the gate mints,
 *   so a verdict answered past the hold cap has somewhere to be delivered
 *   (spec `approval-verdict-delivery`). Omitted on every sessionless surface.
 * @returns The same tools, gated, with `approvalToken` advertised where required.
 * @throws If any tool declares no tier in `MCP_TOOL_TIERS`.
 */
export function gateHandRegisteredMcpTools<T extends SdkMcpTool>(
  tools: readonly T[],
  resolveContext?: () => Promise<
    { identity?: AgentIdentity; userId?: string; agentIdentityPresented?: boolean } | undefined
  >,
  hold?: CapabilityApprovalHold,
  resolveRequestingSession?: () => ApprovalRequestingSession | undefined
): T[] {
  return tools.map((definition) => {
    const action = gatedActionForMcpTool(definition.name);
    const handler = definition.handler;
    return {
      ...definition,
      inputSchema: gatedInputSchema(action, definition.inputSchema),
      handler: async (args: never, extra: unknown): Promise<CallToolResult> => {
        // Resolved ONCE per call: the resolver memoizes per session, but reading
        // it twice here would still be two awaits for one fact.
        const context = await resolveContext?.();
        const identity = context?.identity;
        const requestingSession = resolveRequestingSession?.();
        return runGatedInSession(
          {
            action,
            args,
            ...(identity ? { identity } : {}),
            // The same caller facts this session's capabilities get (member-checks §6.2).
            ...(context?.agentIdentityPresented ? { agentIdentityPresented: true } : {}),
            ...(context?.userId !== undefined ? { userId: context.userId } : {}),
            ...(requestingSession ? { requestingSession } : {}),
            // `interactive: true` — this entry point wraps the IN-SESSION server,
            // where `control_ui` exists, so a gated call may be told to put the
            // approval in front of the operator (DOR-1570).
            interactive: true,
            origin: 'session',
          },
          {
            invoke: (input: Record<string, unknown>) => handler(input as never, extra),
            ...(hold ? { hold } : {}),
            extra,
            audit: {
              name: definition.name,
              action,
              ...(identity ? { identity } : {}),
              inSession: true,
              ...(requestingSession ? { sessionId: requestingSession.sessionId } : {}),
            },
          }
        );
      },
      // The wrapper reproduces the SDK's tool shape field for field; the cast
      // restores the caller's concrete type, which a spread of a generic widens.
    } as unknown as T;
  });
}

/**
 * Read a hand-registered tool's result the way a capability returns one: the
 * JSON its text carries (or the text itself), and an error result as a thrown
 * {@link CapabilityToolError}, so the request tool answers exactly as the tool
 * would have.
 */
function unwrapToolResult(result: CallToolResult): unknown {
  const first = result.content?.[0];
  const text = first && first.type === 'text' ? first.text : undefined;
  let payload: unknown = text;
  if (text !== undefined) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (result.isError) throw new CapabilityToolError(payload ?? { error: 'The tool failed.' });
  return payload ?? null;
}

/**
 * Build the {@link HandToolReach} for one server's hand-registered tools: the
 * tools it built, hidden ones included, which the request tool reaches when an
 * agent asks past a Blocked permission (spec `agent-permissions` D8).
 *
 * Every request runs the SAME gate a direct call runs, marked `blockedRequest`,
 * so the person is asked about exactly this tool and these arguments, the
 * blocked-request limits apply, and a granted token is honored only on this
 * path. A refusal is thrown as a {@link CapabilityGateRefusal}, which is how the
 * request tool's in-session hold knows to wait.
 *
 * @param tools - The server's raw (ungated) hand-registered tool definitions,
 *   read on every request (a registrar fills it after the reach exists).
 * @param surface - What this server records on an approval: whether it can put
 *   a card in front of the operator, where it arrived, and (in session) which
 *   session to deliver a late verdict to.
 * @returns The reach to hand to the request tool.
 */
export function createHandToolReach(
  tools: readonly SdkMcpTool[],
  surface: {
    interactive: boolean;
    origin: ApprovalOrigin;
    resolveRequestingSession?: () => ApprovalRequestingSession | undefined;
  }
): HandToolReach {
  // Read live, not snapshotted: the external registrar hands this its list
  // before the domains have registered into it.
  const find = (name: string) => tools.find((tool) => tool.name === name);
  return {
    has: (name) => find(name) !== undefined,
    request: async (name, args, options) => {
      const tool = find(name);
      if (!tool) throw new Error(`No hand-registered tool called "${name}" on this server.`);
      // Parsed the way the SDK parses a direct call, so the tool's handler sees
      // what it would have, and the approval binds to the value that runs.
      const parsed = z.object(tool.inputSchema).safeParse(args);
      if (!parsed.success) {
        throw new CapabilityToolError({
          error: `Those arguments do not fit "${name}": ${z.prettifyError(parsed.error)}`,
          code: 'INVALID_ARGUMENTS',
        });
      }
      const requestingSession = surface.resolveRequestingSession?.();
      const outcome = await runGate({
        action: gatedActionForMcpTool(name),
        args: parsed.data,
        identity: options.identity,
        interactive: surface.interactive,
        origin: surface.origin,
        blockedRequest: { reason: options.reason },
        ...(options.approvalToken ? { approvalToken: options.approvalToken } : {}),
        ...(requestingSession ? { requestingSession } : {}),
      });
      if (!outcome.allowed) {
        const { decision } = outcome;
        throw decision.outcome === 'member_refused'
          ? new CapabilityToolError(decision.payload)
          : new CapabilityGateRefusal(decision);
      }
      const { input } = outcome;
      const result = await invokeAudited(
        {
          name,
          action: gatedActionForMcpTool(name),
          ...(options.identity ? { identity: options.identity } : {}),
          inSession: surface.origin === 'session',
          ...(requestingSession ? { sessionId: requestingSession.sessionId } : {}),
        },
        outcome,
        () => tool.handler(input, undefined)
      );
      return unwrapToolResult(result);
    },
  };
}

/**
 * The brand that makes {@link ToolRegistrar} mean "gated" rather than merely
 * "has a `registerTool` method".
 *
 * Type-only and never exported: `declare const` means this has NO runtime value,
 * so the brand costs nothing at runtime and nothing outside this module can name
 * it. That is what makes {@link ToolRegistrar} nominal rather than structural.
 * {@link gatedToolRegistrar} claims it with a type assertion, never by writing a
 * property — writing one would throw, since the symbol does not exist at run time.
 */
declare const GATED: unique symbol;

/**
 * What the per-domain external registration functions register against.
 *
 * ## Why this is branded, which is the whole guarantee
 *
 * The obvious spelling, `Pick<McpServer, 'registerTool'>`, is STRUCTURAL — and a
 * real `McpServer` has a `registerTool`, so it satisfies it. Review proved what
 * that costs: swapping `registrar` back to the raw `server` for three domains in
 * `mcp-server.ts` type-checked cleanly, passed all 33 gate tests, and left 20
 * external tools silently ungated. The guarantee was one line passing the right
 * variable, which is a convention, not a type.
 *
 * The brand fixes that. A raw `McpServer` now fails to compile with `Property
 * '[GATED]' is missing`, so the ONLY thing a registration function can be handed
 * is a registrar that ran the gate. That matters even though today's runtime
 * consequence is zero (none of those three domains holds a destructive tool):
 * promoting any tool in them would otherwise re-open the exact silent regression
 * this module exists to close, and it would look like a one-word change.
 */
export type ToolRegistrar = Pick<McpServer, 'registerTool'> & { readonly [GATED]: true };

/**
 * Compile-time proof that the brand is load-bearing.
 *
 * Resolves to `true` while a raw `McpServer` does NOT satisfy {@link ToolRegistrar},
 * and to `never` the moment it does — at which point this assignment stops
 * compiling and `tsc` names this line.
 *
 * It lives in production source rather than in the test file on purpose, though
 * the reason has narrowed. It used to be that `apps/server/tsconfig.json` excluded
 * `src/**\/__tests__/**` wholesale, so a `@ts-expect-error` anywhere in a test was
 * decoration that could never fail. DOR-508 put the test files in the tsc program,
 * so that is no longer true in general.
 *
 * It is still true for `__tests__/mcp-tool-gate.test.ts` specifically: that file is
 * one of the test files quarantined in the tsconfig's `exclude` while its own type
 * errors are worked off, so a pin written there today would still be decoration.
 * Once it leaves quarantine, this pin can move next to the tests it describes. The
 * one guarantee this whole module rests on deserves a check that can actually fail.
 */
const _rawServerIsNotARegistrar: McpServer extends ToolRegistrar ? never : true = true;

/**
 * Wrap an external `McpServer` so every tool registered through it runs the tier
 * gate first.
 *
 * A tool whose permission is Blocked for this caller is gated all the same but
 * NOT registered on the server, so it is not in the list the caller sees (spec
 * `agent-permissions` D15); it stays reachable through {@link HandToolReach} for
 * the request tool, exactly like the in-session server's hidden tools.
 *
 * @param server - The real external `McpServer` to register against.
 * @param identity - The calling agent, when the request carried a resolved
 *   identity token. This server is rebuilt per request, so one identity covers
 *   every tool it registers.
 * @param hiddenToolNames - Tools this caller is not shown.
 * @param callerFacts - The signed-in person and whether an agent token was presented, as
 *   this request's capabilities get them, so the member gate sees the same caller.
 * @returns A registrar to hand to the per-domain registration functions, and the
 *   reach the request tool is handed.
 */
export function gatedToolRegistrar(
  server: McpServer,
  identity?: AgentIdentity,
  hiddenToolNames: ReadonlySet<string> = new Set(),
  callerFacts: { readonly userId?: string; readonly agentIdentityPresented?: boolean } = {}
): ToolRegistrar & { readonly reach: HandToolReach } {
  const built: SdkMcpTool[] = [];
  const registerTool: ToolRegistrar['registerTool'] = ((
    name: string,
    config: { description?: string; inputSchema?: z.ZodRawShape },
    cb: (args: never, extra: unknown) => Promise<CallToolResult>
  ) => {
    const action = gatedActionForMcpTool(name);
    built.push({
      name,
      description: config.description ?? '',
      inputSchema: config.inputSchema ?? {},
      handler: (args, extra) => cb(args as never, extra),
    });
    // Hidden, not unbuilt: the request tool still reaches it through `reach`.
    if (hiddenToolNames.has(name)) return undefined as never;
    return server.registerTool(
      name,
      { ...config, inputSchema: gatedInputSchema(action, config.inputSchema ?? {}) },
      (async (args: never, extra: unknown): Promise<CallToolResult> => {
        // `interactive: false` — the external `/mcp` server is sessionless, so
        // the UI tools are not registered and must not be suggested.
        const outcome = await runGate({
          action,
          args,
          ...(identity ? { identity } : {}),
          // The same caller facts this request's capabilities get (member-checks §6.2).
          ...(callerFacts.agentIdentityPresented ? { agentIdentityPresented: true } : {}),
          ...(callerFacts.userId !== undefined ? { userId: callerFacts.userId } : {}),
          // `interactive: false` — the external `/mcp` server is sessionless, so
          // the UI tools are not registered and must not be suggested.
          interactive: false,
          origin: 'external-mcp',
        });
        if (!outcome.allowed) return outcome.result;
        const { input } = outcome;
        return invokeAudited(
          { name, action, ...(identity ? { identity } : {}), inSession: false },
          outcome,
          () => cb(input as never, extra)
        );
        // The SDK's `registerTool` is generic over the input and output shapes it
        // is handed; this wrapper is deliberately shape-agnostic, so the two casts
        // bridge that and are confined to this factory.
      }) as never
    );
  }) as ToolRegistrar['registerTool'];

  // The brand exists only in the type system — `GATED` is `declare`d, so it has no
  // runtime value and writing `[GATED]: true` here would throw. The assertion is
  // the whole mechanism, and this factory is the one place entitled to make it,
  // because it is the one place that ran the gate.
  const reach = createHandToolReach(built, { interactive: false, origin: 'external-mcp' });
  return { registerTool, reach } as unknown as ToolRegistrar & { readonly reach: HandToolReach };
}
