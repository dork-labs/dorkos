/**
 * The home calling a kit tool that runs on the agent computer (spec
 * `space-computer-contract` §5.4, step W13): the `kit.call` request.
 *
 * The tools of the computer tools kit are listed and gated on the home and run
 * on the computer. Once the home's gate allows a call, the home sends
 * `kit.call` with the call's agent, chat, run, tool, input and the wire's own
 * caller facts ({@link KitWireCallerFactsSchema}).
 * The computer answers with a `tools.call` answer ({@link KitCallAnswerSchema}),
 * images included. The home gives a call up with `cancel { id }`.
 *
 * **Repeats.** `callId` is a ULID the home makes once per call and keeps when
 * it sends the call again after a drop; the frame's `id` is only the
 * connection's request id (`r1`, `r2`, ...), which starts over on each
 * connection. The computer keys each call by `callId`: a repeat while the
 * original runs joins it, and a repeat after it finished gets the stored
 * outcome for 10 minutes. Nothing runs twice.
 *
 * The spec names `wire/tools.ts` as this schema's home. It lives here instead
 * because it is built from `session-relay-agent-computer.ts`'s tool name, input
 * bound and answer, and that file imports `wire/tools.ts`: importing back would
 * be a cycle.
 *
 * @module shared/wire/kit
 */
import { z } from 'zod';
import { jsonByteLength } from '../bounded-json.js';
import { AGENT_ID_PATTERN } from '../dork-ref.js';
import {
  RelayAgentIdSchema,
  RelayRequestIdSchema,
  RelaySessionIdSchema,
  SESSION_RELAY_MAX_INNER_FRAME_BYTES,
} from '../session-relay.js';
import {
  AGENT_COMPUTER_MAX_BODY_BYTES,
  AGENT_COMPUTER_MAX_TOOL_INPUT_BYTES,
  RelayToolCallAnswerSchema,
  ToolNameSchema,
  boundedJsonValue,
} from '../session-relay-agent-computer.js';

/**
 * What the home vouches for about a `kit.call`'s caller, over the wire
 * (Security S8). No home path crosses: not the agent's folder, not the chat's
 * folder, nothing of the home's disk. The caller is the request's `agentId`
 * and the one chat it may see is the request's `sessionId`; the computer
 * resolves the agent's folder from its own placement (`agents.sync`) and
 * refuses an agent not placed on it, running nothing.
 *
 * - `agentLive`: whether the home vouches for the agent's identity as live. A
 *   revoked or expired one is `false`, and the computer then hands the tool no
 *   agent folder, so a handler that acts as the agent refuses, as on a Mac.
 *
 * A Mac's own in-process calls keep `KitCallerFactsSchema` (`computer-kit.ts`).
 */
export const KitWireCallerFactsSchema = z.strictObject({
  agentLive: z.boolean(),
});

/** See {@link KitWireCallerFactsSchema}. */
export type KitWireCallerFacts = z.infer<typeof KitWireCallerFactsSchema>;

/** One `kit.call`: the `tools.call` shape, plus its `callId`, `runId?` and the wire's caller facts. */
export const KitCallRequestSchema = z
  .strictObject({
    op: z.literal('kit.call'),
    callId: z.string().regex(AGENT_ID_PATTERN),
    agentId: RelayAgentIdSchema,
    sessionId: RelaySessionIdSchema,
    runId: z.string().regex(AGENT_ID_PATTERN).optional(),
    tool: ToolNameSchema,
    input: boundedJsonValue(AGENT_COMPUTER_MAX_TOOL_INPUT_BYTES),
    callerFacts: KitWireCallerFactsSchema,
  })
  .refine((body) => jsonByteLength(body) <= AGENT_COMPUTER_MAX_BODY_BYTES, {
    message: 'Too large to send in one frame',
  });

/** See {@link KitCallRequestSchema}. */
export type KitCallRequest = z.infer<typeof KitCallRequestSchema>;

/** A `kit.call` inside a request frame, as the home sends it. */
export const KitCallRequestFrameSchema = z.strictObject({
  type: z.literal('request'),
  id: RelayRequestIdSchema,
  request: KitCallRequestSchema,
});

/** See {@link KitCallRequestFrameSchema}. */
export type KitCallRequestFrame = z.infer<typeof KitCallRequestFrameSchema>;

/**
 * A `kit.call` answer: the same outcome a `tools.call` answers with, images
 * included, output and pictures together inside the one output bound, and
 * the whole answer inside one frame.
 */
export const KitCallAnswerSchema = RelayToolCallAnswerSchema.refine(
  (answer) => jsonByteLength(answer) <= AGENT_COMPUTER_MAX_BODY_BYTES,
  { message: 'Too large to send in one frame' }
);

/** The kit tool answered with more than one answer carries. Never cut. */
export const KIT_ANSWER_TOO_LARGE = {
  ok: false,
  code: 'kit_answer_too_large',
  message: 'That tool answered with more than can be sent back.',
} as const satisfies KitCallAnswer;

/**
 * The kit tool answered with something that is not a `kit.call` answer, though
 * it fits the bounds: a malformed answer, never sent on.
 */
export const KIT_INVALID_ANSWER = {
  ok: false,
  code: 'invalid_answer',
  message: 'That tool answered with something this computer cannot send back.',
} as const satisfies KitCallAnswer;

/** See {@link KitCallAnswerSchema}. */
export type KitCallAnswer = z.infer<typeof KitCallAnswerSchema>;

/**
 * Encode one `kit.call` request frame, checked against its schema and the
 * inner frame cap, or `null` when it cannot go out.
 *
 * @param id - The connection's request id.
 * @param request - The call.
 */
export function encodeKitCallFrame(id: string, request: KitCallRequest): string | null {
  const parsed = KitCallRequestFrameSchema.safeParse({ type: 'request', id, request });
  if (!parsed.success) return null;
  const text = JSON.stringify(parsed.data);
  return Buffer.byteLength(text, 'utf8') <= SESSION_RELAY_MAX_INNER_FRAME_BYTES ? text : null;
}
