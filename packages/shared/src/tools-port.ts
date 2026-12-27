/**
 * The tools port: the one runtime-neutral door to DorkOS tools (spec
 * `computer-side-starts-alone` §5.1, step C10).
 *
 * A computer lists the DorkOS tools an agent may see on a turn, and calls one,
 * through {@link ToolsPort}. The space side holds every handler, tier, gate,
 * card and audit record; a transport (Claude Code's SDK glue, the loopback
 * listener, later the wire) holds none of them. On a Mac the port is a function
 * call; between a home and its agent computer the same shapes ride
 * `tools.list` and `tools.call` (`session-relay-agent-computer.ts`), where each
 * optional field below goes only to a peer that named its feature
 * ({@link TOOLS_PORT_FEATURE_FIELDS}; the wire step builds on these shapes, not
 * beside them).
 *
 * Every value here is plain data: a context never carries a bearer, a session
 * object or a function.
 *
 * @module shared/tools-port
 */
import { z } from 'zod';
import type { CapabilityTier } from './capabilities.js';
import { RelayAgentIdSchema } from './session-relay.js';
import {
  RelayListedToolSchema,
  RelayToolCallAnswerSchema,
  RelayToolCallOutcomeSchema,
  RelayToolSummarySchema,
  type RelayToolCallOutcome,
  type RelayToolSummary,
} from './session-relay-agent-computer.js';
import { RunIdSchema } from './turn-port.js';
import type { WireFeature } from './wire/features.js';
import {
  BackgroundWorkIdSchema,
  ToolExposureSchema,
  ToolImageSchema,
  type ToolExposure,
  type ToolImage,
} from './wire/tools.js';

export {
  BackgroundWorkIdSchema,
  RelayToolCallOutcomeSchema,
  RelayToolSummarySchema,
  ToolExposureSchema,
  ToolImageSchema,
  type RelayToolCallOutcome,
  type RelayToolSummary,
  type ToolExposure,
  type ToolImage,
};

/** See {@link BackgroundWorkIdSchema}. */
export type BackgroundWorkId = z.infer<typeof BackgroundWorkIdSchema>;

/**
 * Who is asking, and on which run. Every list and call names its agent and its
 * chat. A transport that knows the turn a call belongs to names `runId`; a call
 * from background work names both `runId` and `backgroundWorkId`, and neither
 * is ever inferred for it, so a `backgroundWorkId` without a `runId` is refused
 * here, before any lookup.
 */
export const ToolsPortContextSchema = z
  .strictObject({
    agentId: RelayAgentIdSchema,
    sessionId: z.string().min(1).max(200),
    runId: RunIdSchema.optional(),
    backgroundWorkId: BackgroundWorkIdSchema.optional(),
  })
  .refine((ctx) => ctx.backgroundWorkId === undefined || ctx.runId !== undefined, {
    message: 'A call from background work names its run',
    path: ['runId'],
  });

/** See {@link ToolsPortContextSchema}. */
export type ToolsPortContext = z.infer<typeof ToolsPortContextSchema>;

/** One tool as the port lists it: the wire summary, plus how it is exposed. */
export const ToolsPortToolSchema = RelayListedToolSchema;

/** See {@link ToolsPortToolSchema}. */
export type ToolsPortTool = z.infer<typeof ToolsPortToolSchema>;

/**
 * A tool's answer as the port returns it: the wire outcome, where an `ok`
 * answer may also carry pictures. Output and pictures together stay inside the
 * one output bound, so an answer the port returns always fits `tools.call`.
 *
 * A failed answer's `message` is the tool's error text exactly as the agent
 * would read it, at most 1,000 characters; a longer one is cut at a character
 * boundary and ends with a plain mark that it was cut. It is text to hand on,
 * never parsed back into an object: `code` is the only field code may branch
 * on. Gate refusals and asks are `ok` answers, as they are on every MCP door.
 */
export const ToolsPortOutcomeSchema = RelayToolCallAnswerSchema;

/** See {@link ToolsPortOutcomeSchema}. */
export type ToolsPortOutcome = z.infer<typeof ToolsPortOutcomeSchema>;

/**
 * How a call reached the port. The server sets it from the connection the call
 * came in on, never from anything the caller sent.
 *
 * - `loopback`: the listener for Codex, OpenCode, Doe and `computer-local`; the
 *   caller is the bearer's principal, bound to one turn binding.
 * - `in-process`: Claude Code's SDK glue, whose server a warm process keeps
 *   across turns; the run is read per call from the live session, never fixed
 *   when the server is built (C11-2b).
 * - `wire`: an agent computer's `tools.list` / `tools.call`; the caller is the
 *   connection's proven host id (the wire step).
 *
 * No transport guesses a run in C10 (security K2): each of these knows its
 * turn. Whether a run may ever be guessed is a property of the transport,
 * never of `runId` being left out of a context. The external `/mcp` server,
 * A2A and HTTP never reach the port, so they never get a run.
 */
export const TOOLS_PORT_TRANSPORTS = ['loopback', 'in-process', 'wire'] as const;

/** See {@link TOOLS_PORT_TRANSPORTS}. */
export type ToolsPortTransport = (typeof TOOLS_PORT_TRANSPORTS)[number];

/**
 * Every refusal the port itself answers, one closed set with constant words
 * (security M4). Each is an `ok: false` outcome inside a normal answer, never
 * a frame refusal, so on the wire it never counts toward a connection's
 * refusal budget (K4). A gate or tool refusal keeps its own code.
 *
 * - `not_your_run`: the call does not bind to exactly one run the server's
 *   caller owns: no run, two, another agent's, a body naming another run, a
 *   paused, stopped or ended one, or background work the run did not register.
 *   One code for all of them, so a refusal says nothing about another run.
 * - `tool_not_found`: no such tool for this caller, including one hidden from
 *   its runtime (M3), so a hidden tool reads exactly like a missing one.
 * - `tools_unavailable`: the port is not wired on this server.
 */
export const TOOLS_PORT_REFUSALS = {
  not_your_run: 'This call is not part of a running turn of yours.',
  tool_not_found: 'No such DorkOS tool here.',
  tools_unavailable: 'DorkOS tools are not available on this server.',
} as const;

/** One refusal code the port answers. See {@link TOOLS_PORT_REFUSALS}. */
export type ToolsPortRefusalCode = keyof typeof TOOLS_PORT_REFUSALS;

/**
 * The port's refusal as a tool outcome.
 *
 * @param code - Which refusal.
 */
export function toolsPortRefusal(code: ToolsPortRefusalCode): ToolsPortOutcome {
  return { ok: false, code, message: TOOLS_PORT_REFUSALS[code] };
}

/**
 * The one door to DorkOS tools. A tool that fails, or a call the gate or the
 * run rule refuses, is an `ok: false` outcome, never a throw. Unwired, a port
 * refuses every list and call; nothing falls back to a direct call.
 *
 * Every method takes two things: the context the call names (plain data, a
 * claim) and the caller the server built from the connection (`Caller`: the
 * loopback principal, or the wire's proven host id). The run rule decides
 * against the caller and checks the context against it; it never trusts the
 * context alone (security K1). `Caller` is the server's own type, so it never
 * crosses a wire and is never parsed from one.
 *
 * @typeParam Caller - What the server knows about who is calling.
 */
export interface ToolsPort<Caller> {
  /**
   * The tools this agent may see on this turn.
   *
   * @param ctx - The agent, the chat and, when the transport knows it, the run.
   * @param caller - Who the server proved is calling.
   */
  list(ctx: ToolsPortContext, caller: Caller): Promise<readonly ToolsPortTool[]>;
  /**
   * Call one tool, decided at the level and marks of the run it belongs to.
   *
   * @param ctx - The agent, the chat and, when the transport knows it, the run.
   * @param caller - Who the server proved is calling.
   * @param tool - The tool's listed name.
   * @param input - The arguments, as the model sent them.
   * @param signal - Ends a held call when the turn or the client gives up.
   */
  call(
    ctx: ToolsPortContext,
    caller: Caller,
    tool: string,
    input: unknown,
    signal: AbortSignal
  ): Promise<ToolsPortOutcome>;
}

/**
 * The internal capabilities a tool may reach through the port's sub-call door
 * (spec `computer-side-starts-alone` §5.11): a closed, frozen list written here,
 * never built from config or the registry. They have no MCP, CLI or HTTP
 * surface, so no agent's tool list, `/mcp` listing or catalog names them. A
 * test pins the exact entries; one joins only by editing this list on purpose.
 */
export const TOOLS_PORT_INNER_TOOLS: readonly string[] = Object.freeze([
  'canvas.read_session_document',
  'canvas.read_session_state',
  'rooms.read_room_canvas_state',
  'rooms.read_canvas_folders',
  'rooms.apply_canvas_command',
]);

/**
 * Which inner tools each outer tool may reach through the sub-call door
 * (§5.11), by capability id: a pin, so a tool reaches only its own inner tools
 * and never another tool's. Every door (the port's, the direct path's, and the
 * kit home's hand-off) reads this one map; a pair it does not name is
 * `tool_not_found`, the same answer a missing tool gets.
 */
export const TOOLS_PORT_INNER_TOOLS_OF: Readonly<Record<string, readonly string[]>> = Object.freeze(
  {
    'ui.control': Object.freeze(['rooms.read_canvas_folders', 'rooms.apply_canvas_command']),
    'ui.state': Object.freeze(['rooms.read_room_canvas_state', 'canvas.read_session_state']),
    'ui.read_canvas_document': Object.freeze(['canvas.read_session_document']),
  }
);

/**
 * Whether an outer tool may reach an inner one through the sub-call door.
 *
 * @param outer - The outer tool's capability id.
 * @param inner - The inner tool's capability id.
 */
export function toolsPortMayReach(outer: string, inner: string): boolean {
  return (
    Object.hasOwn(TOOLS_PORT_INNER_TOOLS_OF, outer) &&
    TOOLS_PORT_INNER_TOOLS_OF[outer]!.includes(inner) &&
    TOOLS_PORT_INNER_TOOLS.includes(inner)
  );
}

/**
 * The optional fields each tools feature adds, beyond the wire's base shapes.
 * In process every feature is on; a sender on the wire drops a feature's
 * fields for a peer that did not name it.
 */
export const TOOLS_PORT_FEATURE_FIELDS = {
  'tools.call.run': ['runId', 'backgroundWorkId'],
  'tools.list.exposure': ['exposure'],
  'tools.call.images': ['images'],
} as const satisfies Partial<Record<WireFeature, readonly string[]>>;

/**
 * Why a call was refused outright rather than queued for approval.
 *
 * - `operator_denied` — a person said no to this exact action.
 * - `enforcement_unavailable` — the gate was never wired to an approval service,
 *   so there is nobody to ask. Refused rather than allowed (`tier-enforcement.ts`, module doc).
 * - `input_not_bindable` — the input cannot be canonicalized without losing
 *   information, so no approval could honestly cover it. Refused, because an
 *   approval bound to a hash that ignores part of the action is worse than none.
 * - `permission_blocked` — the action's permission area (or the action itself)
 *   resolved to Blocked for this caller (spec `agent-permissions` D3). Not a tier
 *   answer; it shares this union so every surface that already renders a refusal
 *   renders this one too, with no second shape to teach anybody.
 * - `request_pending` — the agent asked past Blocked with `request_permission`
 *   while an earlier request in the same area is still waiting on a person
 *   (spec `agent-permissions` D8). No second card.
 * - `recently_denied` — a person denied this agent this action in the last day.
 * - `request_limit` — the agent made five blocked requests in the last hour.
 */
export type TierDeniedReason =
  | 'operator_denied'
  | 'enforcement_unavailable'
  | 'input_not_bindable'
  | 'permission_blocked'
  | 'request_pending'
  | 'recently_denied'
  | 'request_limit';

/** The result a refused caller receives instead of the capability's output. */
export interface TierDeniedPayload {
  /** Discriminator. Always `denied`. */
  status: 'denied';
  /** The capability that did NOT run. */
  capabilityId: string;
  /** Its human-facing title. */
  capabilityTitle: string;
  /** Its permission tier, from the registry. */
  tier: CapabilityTier;
  /** Why it was refused. */
  reason: TierDeniedReason;
  /**
   * Whether asking a person could ever change this answer. `false` for a refusal
   * nobody can approve past, so an agent does not loop on a request that can
   * never be granted.
   */
  approvable: boolean;
  /** One plain sentence a model can act on. */
  message: string;
  /** The approval a person denied, when that is why this was refused. */
  approvalId?: string;
}
