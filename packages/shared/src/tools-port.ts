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
import { jsonByteLength } from './bounded-json.js';
import { RelayAgentIdSchema } from './session-relay.js';
import {
  AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES,
  RelayToolCallOutcomeSchema,
  RelayToolSummarySchema,
  type RelayToolCallOutcome,
  type RelayToolSummary,
} from './session-relay-agent-computer.js';
import { RunIdSchema } from './turn-port.js';
import type { WireFeature } from './wire/features.js';

export {
  RelayToolCallOutcomeSchema,
  RelayToolSummarySchema,
  type RelayToolCallOutcome,
  type RelayToolSummary,
};

/**
 * One piece of background work, by the id its runtime gave it when it started
 * (`BackgroundTaskStartedEventSchema.taskId`). Registered with its run before
 * any call may name it (§5.1, condition 1).
 */
export const BackgroundWorkIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\w.:-]+$/);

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

/**
 * The MCP hints a tool is listed with. Advisory to the model's client; the
 * gate never reads them.
 */
const ToolAnnotationsSchema = z.strictObject({
  title: z.string().min(1).max(200).optional(),
  readOnlyHint: z.boolean().optional(),
  destructiveHint: z.boolean().optional(),
  idempotentHint: z.boolean().optional(),
  openWorldHint: z.boolean().optional(),
});

/**
 * How a tool is listed beyond its name, words and input (feature
 * `tools.list.exposure`): whether a client loads it eagerly, the hint a
 * deferred client searches by, and its MCP annotations.
 */
export const ToolExposureSchema = z.strictObject({
  alwaysLoad: z.boolean().optional(),
  searchHint: z.string().min(1).max(1_000).optional(),
  annotations: ToolAnnotationsSchema.optional(),
});

/** See {@link ToolExposureSchema}. */
export type ToolExposure = z.infer<typeof ToolExposureSchema>;

/** One tool as the port lists it: the wire summary, plus how it is exposed. */
export const ToolsPortToolSchema = RelayToolSummarySchema.extend({
  exposure: ToolExposureSchema.optional(),
});

/** See {@link ToolsPortToolSchema}. */
export type ToolsPortTool = z.infer<typeof ToolsPortToolSchema>;

/** One picture a tool answered with (feature `tools.call.images`), as base64 bytes. */
export const ToolImageSchema = z.strictObject({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
  data: z.string().min(1).base64(),
});

/** See {@link ToolImageSchema}. */
export type ToolImage = z.infer<typeof ToolImageSchema>;

const [OkOutcomeSchema, FailedOutcomeSchema] = RelayToolCallOutcomeSchema.options;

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
export const ToolsPortOutcomeSchema = z
  .discriminatedUnion('ok', [
    OkOutcomeSchema.extend({ images: z.array(ToolImageSchema).min(1).max(8).optional() }),
    FailedOutcomeSchema,
  ])
  .refine(
    (outcome) =>
      !outcome.ok ||
      outcome.images === undefined ||
      jsonByteLength({ output: outcome.output, images: outcome.images }) <=
        AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES,
    { message: 'Too large to answer in one call' }
  );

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
 * The optional fields each tools feature adds, beyond the wire's base shapes.
 * In process every feature is on; a sender on the wire drops a feature's
 * fields for a peer that did not name it.
 */
export const TOOLS_PORT_FEATURE_FIELDS = {
  'tools.call.run': ['runId', 'backgroundWorkId'],
  'tools.list.exposure': ['exposure'],
  'tools.call.images': ['images'],
} as const satisfies Partial<Record<WireFeature, readonly string[]>>;
