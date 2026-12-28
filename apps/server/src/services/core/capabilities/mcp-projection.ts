/**
 * Project registry capabilities onto MCP tool registrations (spec
 * `capability-registry`, task 2.2).
 *
 * Both MCP servers — the SDK-created in-session `dorkos` server and the
 * external `/mcp` server — register full objects with `McpServer.registerTool`.
 * They generate their tool surface from the same registry through these
 * transport-neutral helpers:
 *
 * - {@link capabilitiesForMcpServer} selects the capabilities a given server
 *   advertises (from each capability's `surfaces.mcp.servers`).
 * - {@link capabilityMcpInputObject} retains the full advertised object,
 *   defaults and refinements, rejecting unknown top-level arguments.
 * - {@link deriveMcpAnnotations} regenerates the four MCP tool-annotation hints
 *   from the permission tier plus the two per-tool overrides a tier can't
 *   express (`readOnlyHint`/`destructiveHint` from the tier; `idempotentHint`/
 *   `openWorldHint` from `surfaces.mcp.annotations`).
 * - {@link invokeCapabilityAsMcpResult} runs a capability through the registry
 *   (which validates input and returns plain data) and re-wraps the plain
 *   result — or a {@link CapabilityToolError} — into the MCP text envelope.
 *
 * The thin adapters (`external-mcp/capability-mcp-tools.ts`, the loopback's
 * `startup/agent-tool-reach/registry-tool-source.ts` and Claude Code's
 * `startup/agent-tool-reach/in-session-tools.ts`) do nothing but map these
 * helpers onto their respective server — replacing the former hand-written
 * descriptor walks.
 *
 * @module services/core/capabilities/mcp-projection
 */
import { z } from 'zod';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { McpServerId } from '@dorkos/shared/capabilities';

import { capabilityInputObject } from './input-projection.js';
import type { CapabilityDefinition } from './capability-definition.js';
import type { CapabilityInvocationContext, CapabilityRegistry } from './registry.js';
import { CapabilityImageResult, CapabilityToolError } from './mcp-envelope.js';
import { CapabilityTextResult } from './capability-definition.js';
import {
  APPROVAL_TOKEN_ARGUMENT,
  CapabilityGateRefusal,
  isFreshApprovalAsk,
  splitApprovalToken,
  type ApprovalRequiredPayload,
} from './tier-enforcement.js';
import {
  approvalNoLongerValid,
  awaitCapabilityApproval,
  type CapabilityApprovalHold,
  type CapabilityHoldSession,
} from './capability-approval-hold.js';
import { projectInSessionCard } from './in-session-card.js';
import { canRaiseApproval } from './permission-enforcement.js';
import type { ApprovalService } from '../approvals/index.js';
import { capabilityRuns } from './declarations/requires.js';
import { sessionAccountFacts } from '../member-checks/member-directory.js';

/**
 * What the IN-SESSION MCP surface threads through a tool call that the
 * sessionless surfaces (external `/mcp`, HTTP) have nothing to offer: the live
 * conversation itself.
 *
 * Two things ride it, and they are independent. A destructive ask HOLDS on
 * `approvals` and resumes on the person's decision; a capability declaring
 * `inSessionCard` draws a card on `session` and does not wait for anything.
 *
 * `approvals` is optional as a TYPE CONVENIENCE, not because a real surface ships
 * without it: the in-session adapter only builds this seam when the approval
 * service is wired, so every production caller supplies it. What optionality buys
 * is a test (or a future card-only surface) that wants a session without standing
 * up an approval service, and — the reason it is worth the honesty of saying so —
 * it keeps card-drawing from being silently gated on a service that has nothing
 * to do with cards.
 */
export interface InSessionSurface {
  /** The live session inline cards and hold cards are pushed onto; absent over the wire (W12). */
  session?: CapabilityHoldSession;
  /**
   * The approval primitive a destructive hold waits on, when one is wired — and,
   * while it waits, the single-delivery claim it holds so the out-of-band verdict
   * deliverer cannot answer the same approval twice (spec
   * `approval-verdict-delivery`).
   */
  approvals?: Pick<
    ApprovalService,
    'awaitDecision' | 'getPending' | 'claimVerdictDelivery' | 'releaseVerdictDelivery'
  >;
  /** The tool call's abort signal — a mid-turn interrupt ends any hold. */
  signal?: AbortSignal;
  /** Override the hold cap (tests). */
  capMs?: number;
  /**
   * Whether nobody can answer a card inside the current turn, read per call
   * (spec `agent-permissions` D6). A hold whose turn is unattended does not
   * hold; see `awaitCapabilityApproval`.
   */
  unattended?: () => boolean;
  /** Whether the call's turn binding is still current after a yes (the loopback's; C10-5d). */
  stillBound?: () => boolean;
}

/**
 * The capabilities the given MCP server advertises, in registration order —
 * those whose `surfaces.mcp.servers` includes `server`.
 *
 * @param registry - The composed capability registry.
 * @param server - The MCP server selecting its tools.
 * @returns The capabilities to register on that server.
 */
export function capabilitiesForMcpServer(
  registry: CapabilityRegistry,
  server: McpServerId
): CapabilityDefinition[] {
  // Only what runs here: a capability whose service is off is listed on no server (C9b).
  return registry.capabilities.filter(
    (cap) => cap.surfaces.mcp?.servers.includes(server) && capabilityRuns(registry, cap)
  );
}

/**
 * Project the full ordinary MCP input object, closing top-level arguments while
 * retaining refinements, defaults and nested maps. Outer preprocess pipes stay
 * on the registry's original executable input; this clone never changes it.
 *
 * Eligible tools advertise the retry token beside their declared input. The
 * invocation wrapper removes it before registry parsing and approval binding.
 *
 * @param capability - The capability whose advertised input to project.
 * @param caller - Who the tool is shown to: a program's key can be asked about
 *   a call no other caller is, and its retry carries the token too.
 * @returns A strict full object for ordinary MCP registration, or a
 *   key-dropping one for a capability whose MCP surface says `unknownArguments: 'drop'`.
 */
export function capabilityMcpInputObject(
  capability: CapabilityDefinition,
  caller?: Pick<CapabilityInvocationContext, 'keyWrites'>
): z.ZodObject {
  // A tool moved off the hand gate drops an unknown argument, as it always did (C9a).
  const object = capabilityInputObject(capability);
  const input = capability.surfaces.mcp?.unknownArguments === 'drop' ? object : object.strict();
  return canRaiseApproval(capability, caller?.keyWrites)
    ? input.safeExtend(approvalTokenArgument())
    : input;
}

/**
 * The retry argument of an approval-eligible capability, as a one-key field map.
 *
 * {@link capabilityMcpInputObject} advertises this field under the
 * `canRaiseApproval` rule. A full object rejects an unadvertised token, which
 * would prevent a retry from presenting the approval.
 * Keeping one definition makes the advertised field match
 * {@link splitApprovalToken}, which removes it before registry parsing and
 * input-hash binding.
 *
 * @returns A one-key field map declaring the `approvalToken` argument.
 */
function approvalTokenArgument(): z.ZodRawShape {
  return {
    [APPROVAL_TOKEN_ARGUMENT]: z
      .string()
      .optional()
      .describe(
        'Approval token from a previous call that returned status:approval_required. ' +
          'Omit on the first call. After the person approves in DorkOS, call again with ' +
          'the SAME arguments plus this token.'
      ),
  };
}

/**
 * Regenerate a capability's four MCP tool-annotation hints.
 *
 * `readOnlyHint` and `destructiveHint` derive from the permission tier
 * (`observe` → read-only; `destructive` → destructive). `destructiveHint` is
 * emitted EXPLICITLY as `false` for every non-`destructive` tool because the
 * MCP SDK defaults it to `true`. `idempotentHint` and `openWorldHint` vary
 * within a tier and come from `surfaces.mcp.annotations` (both default `false`);
 * a declared `destructiveHint: true` raises a lower tier's hint, never lowers one.
 *
 * @param capability - The capability whose annotations to derive.
 * @returns The four-hint MCP tool annotations.
 */
export function deriveMcpAnnotations(capability: CapabilityDefinition): ToolAnnotations {
  const hints = capability.surfaces.mcp?.annotations;
  return {
    readOnlyHint: capability.tier === 'observe',
    // Raised by a declared hint, never lowered (Security S1).
    destructiveHint: capability.tier === 'destructive' || hints?.destructiveHint === true,
    idempotentHint: hints?.idempotentHint ?? false,
    openWorldHint: hints?.openWorldHint ?? false,
  };
}

/**
 * The set of MCP tool names in the read-only carve-out — capabilities flagged
 * `surfaces.mcp.readOnlyCarveOut` that the external server advertises. This is
 * the registry-derived portion of `readOnlyMcpToolNames()`, the tokenless
 * carve-out for the login-off `/mcp` surface.
 *
 * Only DorkOS's own capabilities can be in it. A capability with a `source` (a
 * mini app's, or any package's) is skipped whatever it declares: the
 * extension builder never sets the flag, and this is the second lock, so code
 * DorkOS did not write never answers on `/mcp` without a token.
 *
 * @param capabilities - The capabilities to scan (typically a registry's or a
 *   domain set's).
 * @returns The read-only carve-out tool names on the external server.
 */
export function readOnlyCarveOutToolNames(
  capabilities: readonly CapabilityDefinition[]
): Set<string> {
  const names = new Set<string>();
  for (const cap of capabilities) {
    const mcp = cap.surfaces.mcp;
    if (cap.source) continue;
    if (mcp?.readOnlyCarveOut && mcp.servers.includes('external')) {
      names.add(mcp.toolName);
    }
  }
  return names;
}

/**
 * Wrap a plain payload into the MCP envelope both servers return.
 *
 * Text, unless the capability handed back a {@link CapabilityImageResult} — in
 * which case the picture leads and the JSON follows it, which is the two-block
 * shape a model can actually look at.
 *
 * @param payload - What the handler returned.
 * @param isError - Whether this is the handler's failure path.
 * @param structured - Whether a success also carries the payload as
 *   `structuredContent`, for a tool that lists an `outputSchema`.
 * @returns The MCP result.
 */
function textResult(payload: unknown, isError = false, structured = false): CallToolResult {
  if (payload instanceof CapabilityTextResult) {
    return {
      content: [{ type: 'text' as const, text: payload.text }],
      ...(isError ? { isError: true } : {}),
    };
  }
  if (payload instanceof CapabilityImageResult) {
    return {
      content: [
        { type: 'image' as const, data: payload.image.data, mimeType: payload.image.mimeType },
        { type: 'text' as const, text: JSON.stringify(payload.payload, null, 2) },
      ],
      ...(isError ? { isError: true } : {}),
    };
  }
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
    ...(structured && !isError ? { structuredContent: payload as Record<string, unknown> } : {}),
  };
}

/** Whether a capability's successful result also carries `structuredContent`. */
function structuredOf(capability: CapabilityDefinition | undefined): boolean {
  return capability?.surfaces.mcp?.structuredOutput === true;
}

/**
 * Invoke a capability by id through the registry and re-wrap its plain result
 * into the MCP text envelope both servers return.
 *
 * This is the MCP half of the enforcement path (spec `agent-trust` §3.2). Both
 * MCP adapters funnel every tool call through here, and this function does not
 * gate: `registry.invoke` does, from the inside, so no adapter can forget it
 * (DOR-467). All this function adds is the two MCP-specific facts the registry
 * cannot work out for itself — the token rides a tool ARGUMENT rather than a
 * header, so retry instructions must name that argument — and the translation of
 * a refusal back into the MCP envelope.
 *
 * The registry validates the input, gates, runs `invoke`, and returns plain data;
 * this function serializes that data into a text block. A
 * {@link CapabilityToolError} — the handler's `isError` path, re-raised at the
 * plain-data seam — is caught and re-wrapped into the matching `isError` envelope
 * so the wire result is byte-equivalent to the phase-1 handler's. Any other throw
 * (e.g. an input `ZodError`) propagates to the MCP SDK, exactly as the descriptor
 * registration did.
 *
 * @param registry - The composed capability registry.
 * @param id - The capability id to invoke.
 * @param args - Raw tool arguments from the MCP client, optionally carrying an
 *   `approvalToken` for a destructive retry.
 * @param context - Optional request-scoped context (the calling agent's
 *   identity, resolved from the `X-DorkOS-Agent` header or the session's working
 *   directory). Omitting it invokes unattributed, exactly as before.
 * @param surface - Optional in-session seam. Two independent things ride it:
 *   a FRESH destructive approval ({@link isFreshApprovalAsk}) HOLDS inline and
 *   resumes on a grant (DOR-939), and a capability declaring `inSessionCard`
 *   draws its card in the conversation (DOR-1004). Omitted on every sessionless
 *   surface (external `/mcp`, HTTP), which keep the unchanged token/poll flow
 *   and the unchanged full payload.
 * @returns The MCP text-content result.
 */
export async function invokeCapabilityAsMcpResult(
  registry: CapabilityRegistry,
  id: string,
  args: unknown,
  context?: CapabilityInvocationContext,
  surface?: InSessionSurface,
  signal?: AbortSignal
): Promise<CallToolResult> {
  const capability = registry.get(id);
  // Only a tool that can raise a card advertises `approvalToken`, so only such a
  // call has one to lift off — anything else gets its arguments through untouched
  // rather than silently losing a field of that name.
  const { approvalToken, input } =
    capability && canRaiseApproval(capability, context?.keyWrites)
      ? splitApprovalToken(args)
      : { approvalToken: undefined, input: args };

  try {
    const plain = await invokeThroughRegistry(
      registry,
      id,
      input,
      context,
      approvalToken,
      signal ?? surface?.signal
    );
    // The card is drawn from the SUCCESSFUL result and nothing else: a refusal
    // or a throw produced no sign-in link, so there is nothing to put on screen.
    if (surface?.session && capability?.inSessionCard) {
      // `input` is what the caller SENT, not what the registry parsed, so a card
      // reading a field the capability defaults would see `undefined` — neither
      // card capability has one today (DOR-2053).
      return textResult(
        projectInSessionCard(capability.inSessionCard, surface.session, input, plain)
      );
    }
    return textResult(plain, false, structuredOf(capability));
  } catch (err) {
    if (err instanceof CapabilityGateRefusal) {
      const decision = err.decision;
      // In-session hold: a refusal carrying a FRESH approval — one the gate just
      // minted, that nobody has seen — can wait for the operator and resume on a
      // grant, instead of returning the poll payload immediately. That is every
      // ask, not only the first: a token that expired, was already spent, named
      // another action, or matches nothing gets a brand-new approval too
      // (DOR-987). Every other refusal — a ceiling denial, the
      // `awaiting_decision` echo of an approval already on screen, a deny —
      // returns its payload exactly as before, and so does this one on any
      // sessionless surface (no `hold`).
      if (
        surface?.approvals &&
        decision.outcome === 'approval_required' &&
        isFreshApprovalAsk(decision.payload)
      ) {
        const hold: CapabilityApprovalHold = {
          approvals: surface.approvals,
          ...(surface.session ? { session: surface.session } : {}),
          ...(surface.signal ? { signal: surface.signal } : {}),
          ...(surface.capMs !== undefined ? { capMs: surface.capMs } : {}),
          ...(surface.unattended ? { unattended: surface.unattended } : {}),
          ...(surface.stillBound ? { stillBound: surface.stillBound } : {}),
        };
        return holdAndResume(
          registry,
          id,
          input,
          context,
          decision.payload,
          hold,
          structuredOf(capability)
        );
      }
      // A gated or refused call returns the gate's structured payload as an
      // ordinary result (not `isError`): needing an approval is a step in a
      // protocol, not a failure, which is exactly how the marketplace's
      // `requires_confirmation` result has always behaved.
      return textResult(decision.payload);
    }
    if (err instanceof CapabilityToolError) {
      return textResult(err.payload, true);
    }
    throw err;
  }
}

/**
 * Invoke a capability through the registry on the MCP retry channel, carrying any
 * approval token the caller (or a resume) presented.
 *
 * Built field by field rather than spreading the caller's context object: the
 * in-session resolver hands out ONE memoized context per session, so spreading it
 * would forward whatever a shared object happened to carry into a call it has
 * nothing to do with. Only the adapter's own facts reach the registry — and note
 * what is absent: an MCP adapter never mints a trusted marker, because everything
 * arriving here arrived over the wire.
 *
 * **The cost of the allowlist is that a new fact has to be added here or it is
 * silently dropped**, which is what happened to `agentIdentityPresented` on its
 * first pass (DOR-1361): the external `/mcp` router set it, the handler never saw
 * it, and a revoked agent kept posting as the operator with every other seam
 * fixed. Anything a SURFACE observes about its caller belongs in this list; the
 * list is not a security boundary, it is a guard against a shared object's
 * leftovers.
 */
function invokeThroughRegistry(
  registry: CapabilityRegistry,
  id: string,
  input: unknown,
  context: CapabilityInvocationContext | undefined,
  approvalToken: string | undefined,
  signal?: AbortSignal
): Promise<unknown> {
  return registry.invoke(id, input, {
    ...(context?.identity ? { identity: context.identity } : {}),
    ...(context?.agentIdentityPresented ? { agentIdentityPresented: true } : {}),
    ...sessionAccountFacts(context),
    ...(context?.sessionId ? { sessionId: context.sessionId } : {}),
    ...(context?.cwd ? { cwd: context.cwd } : {}),
    ...(context?.narrowedReads ? { narrowedReads: true as const } : {}),
    ...(context?.turnSessionIds ? { turnSessionIds: context.turnSessionIds } : {}),
    ...(context?.runtimeHiddenToolNames
      ? { runtimeHiddenToolNames: context.runtimeHiddenToolNames }
      : {}),
    ...(context?.mcpServer === 'in-session' && context.sessionTurnFacts
      ? { sessionTurnFacts: context.sessionTurnFacts }
      : {}),
    ...(context?.serverPrincipal ? { serverPrincipal: context.serverPrincipal } : {}),
    // Whose chats bound this caller: the registry's gate and the chat readers both ask it.
    ...(context?.seatScope ? { seatScope: context.seatScope } : {}),
    ...(context?.mcpServer ? { mcpServer: context.mcpServer } : {}),
    ...(context?.keyWrites ? { keyWrites: context.keyWrites } : {}),
    // The home's proof of an agent computer (W12): dropped here, the wire table never ran.
    ...(context?.wireComputer ? { wireComputer: context.wireComputer } : {}),
    // The tools port's door to the call's inner tools, and an inner call's outer id (§5.11).
    // Only the port sets them; without this line no in-session or loopback handler had a door.
    ...(context?.subCall ? { subCall: context.subCall } : {}),
    ...(context?.subCallOf ? { subCallOf: context.subCallOf } : {}),
    ...((signal ?? context?.signal) ? { signal: signal ?? context?.signal } : {}),
    // Who is calling, as the `/mcp` gate minted it from this request's own credential (D11).
    // An approval-token retry keeps it only where the approval is bound to the caller too.
    ...(context?.callerPass && (!approvalToken || registry.get(id)?.approvalBindsCaller)
      ? { callerPass: context.callerPass }
      : {}),
    ...(approvalToken ? { approvalToken } : {}),
    retryChannel: 'mcp-argument',
  });
}

/**
 * Hold a fresh destructive ask inline until the operator decides, then resume.
 *
 * On `granted`/`denied` the call is re-invoked with the granted token: the gate
 * consumes it and returns the REAL result on a grant, or throws a
 * {@link CapabilityGateRefusal} carrying the `denied` payload on a refusal. On
 * `timeout` — the cap ran out while the window stayed open — the held call
 * degrades to the EXACT `approval_required` payload today's poll flow returns,
 * never worse. On `expired` it returns `approval_no_longer_valid` instead, because
 * by then that payload would be advertising a dead token and a card nobody can
 * answer (DOR-1932).
 */
async function holdAndResume(
  registry: CapabilityRegistry,
  id: string,
  input: unknown,
  context: CapabilityInvocationContext | undefined,
  payload: ApprovalRequiredPayload,
  hold: CapabilityApprovalHold,
  structured = false
): Promise<CallToolResult> {
  const outcome = await awaitCapabilityApproval(hold, payload);
  // The window closed (or the token was spent elsewhere) while this call waited,
  // so the poll payload is no longer true: there is no live card to answer and
  // the token is dead. Saying otherwise sent the agent to retry with it
  // (DOR-1932).
  if (outcome === 'expired') return textResult(approvalNoLongerValid(payload));
  // `timeout` alone still degrades verbatim — the cap ran out, not the window, so
  // the card really is still on the dashboard and the token really does still work.
  if (outcome !== 'granted' && outcome !== 'denied') return textResult(payload);
  try {
    return textResult(
      await invokeThroughRegistry(registry, id, input, context, payload.approvalToken, hold.signal),
      false,
      structured
    );
  } catch (err) {
    if (err instanceof CapabilityGateRefusal) return textResult(err.decision.payload);
    if (err instanceof CapabilityToolError) return textResult(err.payload, true);
    // The call ended after the answer settled, before the gate spent the token (C10-5d): it
    // ran nothing, so it reports the poll payload and the answer is owed elsewhere.
    if (hold.signal?.aborted) {
      hold.approvals.releaseVerdictDelivery(payload.approvalId);
      return textResult(payload);
    }
    throw err;
  }
}
