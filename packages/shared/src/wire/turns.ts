/**
 * The turn operations over the wire (spec `space-computer-contract` §5.2 and
 * §5.10). Step W14 brought the first: the run fact a computer reports
 * (`run.fact`, framed in `wire/records.ts`). Step W15 adds `turn.start` under
 * `turn.start.run`: the turn port's whole start request, so a computer face
 * gets exactly what a Mac's gets (N1), and the run's prompt facts: the
 * switches and the prompt text blocks the home built (`turn-prompt.ts`). Its
 * rules copy is not inside it; `rules.put` goes first (`wire/rules.ts`).
 *
 * **The byte budget.** The encoded request fits one frame by construction:
 * every field has a cap on its encoded JSON ({@link TURN_START_FIELD_CAPS}),
 * and the caps add up to {@link TURN_START_MAX_BYTES}, leaving the rest of the
 * frame for keys and framing. Each prompt block has a cap of its own inside
 * the prompt facts' cap. The space face sizes a start with
 * {@link turnStartBudgetBreach} and refuses one that passes a cap at
 * `start()`, before anything is saved, with {@link turnStartBudgetReason}
 * naming the part or block and its cap (O19). The computer holds the same
 * budget on receipt.
 *
 * **Step W16** adds the rest of a turn's operations: the per-run stop
 * (`turn.stop`), a person's answer to a native ask (`turn.answer`, agent
 * computers only, a one-time yes or no and nothing standing), and the end of
 * chats (`sessions.end`, for a pause's `endSessionsWhere`). Each is agreed
 * under its own feature.
 *
 * @module shared/wire/turns
 */
import { z } from 'zod';
import { TurnPromptFactsSchema } from '../agent-facts.js';
import { jsonByteLength } from '../bounded-json.js';
import { InterruptReceiptSchema, type InterruptReceipt } from '../schemas.js';
import {
  RelayRequestIdSchema,
  RelaySessionIdSchema,
  SESSION_RELAY_MAX_INNER_FRAME_BYTES,
} from '../session-relay.js';
import { AGENT_COMPUTER_MAX_BODY_BYTES } from '../session-relay-agent-computer.js';
import {
  RunFactSchema,
  RunIdSchema,
  TurnStartAnswerSchema,
  TurnStartRequestSchema,
} from '../turn-port.js';
import { AGENT_COMPUTER_MAX_TURNS } from './limits.js';
import {
  TURN_PROMPT_BLOCK_CAPS,
  TurnPromptBlocksSchema,
  type TurnPromptBlockName,
  type TurnPromptBlocks,
} from './turn-prompt.js';

export * from './turn-prompt.js';

/**
 * A run fact as another computer may report it: any of the turn port's facts
 * but `bound`. A `bound` fact links a loopback tool binding to a run on the
 * home's own computer, which no other computer may claim (security review of
 * #4929); a computer's tool calls name their run instead (`tools.call.run`).
 */
export const WireRunFactSchema = RunFactSchema.refine((fact) => fact.kind !== 'bound', {
  message: 'A bound fact is only this computer’s own',
  path: ['kind'],
});

/** See {@link WireRunFactSchema}. */
export type WireRunFact = z.infer<typeof WireRunFactSchema>;

// === The byte budget (§5.2) ===

/**
 * The cap on each part of a start, in bytes of its encoded JSON (spec §5.2).
 *
 * - `carries`: what says where the turn came from beyond its ids (a room's,
 *   a task's or a relay delivery's own fields, the chat box's details, a
 *   protected source's carry, an approval's verdict, the marks), all
 *   together. A room turn's context is the largest of them.
 * - `rest`: everything not named (ids, origin, tier, ceiling, account,
 *   playbook, preparation, the command intent), all together.
 */
export const TURN_START_FIELD_CAPS = {
  content: 560_000,
  systemPromptAppend: 32_768,
  additionalDirectories: 32_768,
  carries: 32_768,
  promptFacts: 49_152,
  settings: 16_384,
  seedContext: 8_192,
  rest: 8_192,
} as const;

/** One part of a start's byte budget. See {@link TURN_START_FIELD_CAPS}. */
export type TurnStartBudgetPart = keyof typeof TURN_START_FIELD_CAPS;

/** The sum of {@link TURN_START_FIELD_CAPS}: 740,224 bytes, under one frame's body. */
export const TURN_START_MAX_BYTES = Object.values(TURN_START_FIELD_CAPS).reduce(
  (sum, cap) => sum + cap,
  0
);

/** Most folders a start may grant beyond its `cwd`. */
export const TURN_START_MAX_DIRECTORIES = 32;

/** Most encoded bytes of one granted folder's path. */
export const TURN_START_MAX_DIRECTORY_BYTES = 1_024;

/** The request fields measured together as `carries`. */
const CARRY_FIELDS: ReadonlySet<string> = new Set([
  'room',
  'task',
  'relay',
  'chatBox',
  'newDirectChat',
  'approvalVerdict',
  'protectedWords',
  'handoffCarry',
  'docEvents',
  'carriedMarks',
  'wordsFrom',
  'continuationHold',
  'continues',
  'unattended',
]);

/** The request fields with a cap of their own. */
const OWN_CAP_FIELDS = ['content', 'systemPromptAppend', 'settings', 'seedContext'] as const;

/** A start that passes its byte budget: which part, its cap, and its size. */
export interface TurnStartBudgetBreach {
  /** The part of the start, or the prompt block, that passed its cap. */
  readonly part:
    | TurnStartBudgetPart
    | 'directoryCount'
    | 'directoryPath'
    | { readonly block: TurnPromptBlockName };
  readonly cap: number;
  readonly bytes: number;
}

/**
 * The first part of a start that passes its byte budget, or `null` when the
 * whole start fits (spec §5.2, O19). Takes the request as plain data, so the
 * space face can size it before it builds or saves anything.
 *
 * @param run - The start request's fields, as the computer face would get them.
 * @param promptFacts - The run's prompt switches.
 * @param blocks - The prompt text blocks the home built for it.
 */
export function turnStartBudgetBreach(
  run: Readonly<Record<string, unknown>>,
  promptFacts: unknown,
  blocks: Partial<TurnPromptBlocks> = {}
): TurnStartBudgetBreach | null {
  const over = (part: TurnStartBudgetBreach['part'], cap: number, bytes: number) =>
    bytes > cap ? { part, cap, bytes } : null;
  const sizeOf = (value: unknown) => (value === undefined ? 0 : jsonByteLength(value));

  for (const field of OWN_CAP_FIELDS) {
    const breach = over(field, TURN_START_FIELD_CAPS[field], sizeOf(run[field]));
    if (breach) return breach;
  }
  const directories = run.additionalDirectories;
  if (Array.isArray(directories)) {
    const count = over('directoryCount', TURN_START_MAX_DIRECTORIES, directories.length);
    if (count) return count;
    for (const grant of directories as readonly { path?: unknown }[]) {
      const path = over('directoryPath', TURN_START_MAX_DIRECTORY_BYTES, sizeOf(grant?.path));
      if (path) return path;
    }
  }
  const all = over(
    'additionalDirectories',
    TURN_START_FIELD_CAPS.additionalDirectories,
    sizeOf(directories)
  );
  if (all) return all;
  for (const block of Object.keys(TURN_PROMPT_BLOCK_CAPS) as TurnPromptBlockName[]) {
    const breach = over({ block }, TURN_PROMPT_BLOCK_CAPS[block], sizeOf(blocks[block]));
    if (breach) return breach;
  }
  const facts = over(
    'promptFacts',
    TURN_START_FIELD_CAPS.promptFacts,
    sizeOf({ promptFacts, blocks })
  );
  if (facts) return facts;

  const measured = new Set<string>([...OWN_CAP_FIELDS, 'additionalDirectories']);
  const carries: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(run)) {
    if (measured.has(key) || value === undefined) continue;
    (CARRY_FIELDS.has(key) ? carries : rest)[key] = value;
  }
  return (
    over('carries', TURN_START_FIELD_CAPS.carries, jsonByteLength(carries)) ??
    over('rest', TURN_START_FIELD_CAPS.rest, jsonByteLength(rest))
  );
}

/**
 * Why a start was refused for its size, naming the part or prompt block and
 * its cap (O19). The space face's refusal at `start()` carries it.
 *
 * @param breach - What {@link turnStartBudgetBreach} found.
 */
export function turnStartBudgetReason(breach: TurnStartBudgetBreach): string {
  if (typeof breach.part === 'object') {
    return `The ${breach.part.block} prompt block is ${breach.bytes} bytes, over its cap of ${breach.cap}.`;
  }
  if (breach.part === 'directoryCount') {
    return `The start grants ${breach.bytes} extra folders, over the cap of ${breach.cap}.`;
  }
  return `The start's ${breach.part} is ${breach.bytes} bytes, over its cap of ${breach.cap}.`;
}

// === `turn.start` (§5.2) ===

/**
 * `turn.start` under `turn.start.run`: the whole start request and the run's
 * prompt facts. The rules copy went first, by `rules.put`. A start with no
 * `agentId` is served only by a Mac's own computer face, so it never crosses.
 */
export const TurnStartRunSchema = z
  .strictObject({
    op: z.literal('turn.start'),
    run: TurnStartRequestSchema,
    promptFacts: TurnPromptFactsSchema,
    blocks: TurnPromptBlocksSchema,
  })
  .refine((start) => start.run.agentId !== undefined, {
    message: 'A turn on another computer runs as an agent',
    path: ['run', 'agentId'],
  })
  .refine((start) => turnStartBudgetBreach(start.run, start.promptFacts, start.blocks) === null, {
    message: 'Too large for one turn start',
  })
  .refine((start) => jsonByteLength(start) <= AGENT_COMPUTER_MAX_BODY_BYTES, {
    message: 'Too large to send in one frame',
  });

/** See {@link TurnStartRunSchema}. */
export type TurnStartRun = z.infer<typeof TurnStartRunSchema>;

/** A `turn.start` inside a request frame, as the home sends it. */
export const TurnStartFrameSchema = z.strictObject({
  type: z.literal('request'),
  id: RelayRequestIdSchema,
  request: TurnStartRunSchema,
});

/** See {@link TurnStartFrameSchema}. */
export type TurnStartFrame = z.infer<typeof TurnStartFrameSchema>;

/**
 * Encode one `turn.start` frame, checked against the schema the computer
 * decodes with and the inner frame cap, or `null` when it cannot go out.
 *
 * @param id - The request id.
 * @param request - The start.
 */
export function encodeTurnStartFrame(id: string, request: TurnStartRun): string | null {
  const parsed = TurnStartFrameSchema.safeParse({ type: 'request', id, request });
  if (!parsed.success) return null;
  const text = JSON.stringify(parsed.data);
  return new TextEncoder().encode(text).length <= SESSION_RELAY_MAX_INNER_FRAME_BYTES ? text : null;
}

/**
 * The computer's answer to a `turn.start`, or `null` when the body is not
 * one: the turn port's own answer, accepted or refused with a reason.
 *
 * @param body - The `result` frame's body.
 */
export function parseTurnStartAnswer(body: unknown): z.infer<typeof TurnStartAnswerSchema> | null {
  const answer = TurnStartAnswerSchema.safeParse(body);
  return answer.success ? answer.data : null;
}

// === The per-run stop, the answer and the chats' end (§5.2, §6.2; step W16) ===

/** Most chats one `sessions.end` names: the turn limit bounds a computer's live chats. */
export const SESSIONS_END_MAX = AGENT_COMPUTER_MAX_TURNS;

/**
 * `turn.stop { runId, backgroundWorkId? }`: stop one run, or one registered
 * item of it, and never touch a queue. Answered with the receipt vocabulary
 * of ADR `260823-021312`.
 */
export const TurnStopRequestSchema = z.strictObject({
  op: z.literal('turn.stop'),
  runId: RunIdSchema,
  backgroundWorkId: z.string().min(1).max(256).optional(),
});

/** See {@link TurnStopRequestSchema}. */
export type TurnStopRequest = z.infer<typeof TurnStopRequestSchema>;

/**
 * A person's answer as it crosses: a one-time yes or no to one native ask.
 * No standing yes ("always allow") and no name cross: a standing decision is
 * the home's own record, and who answered is stamped on the home (§5.2,
 * "Answers"; §13, "Always allow").
 */
export const WireTurnAnswerSchema = z.strictObject({
  kind: z.literal('tool'),
  approved: z.boolean(),
  denyReason: z.string().max(2_000).optional(),
});

/** See {@link WireTurnAnswerSchema}. */
export type WireTurnAnswer = z.infer<typeof WireTurnAnswerSchema>;

/**
 * `turn.answer { runId, askId, inputDigest, response }`, agent computers only:
 * bound to the run, the ask and the digest of the exact input the card showed,
 * so it works once and only for that input.
 */
export const TurnAnswerRequestSchema = z.strictObject({
  op: z.literal('turn.answer'),
  runId: RunIdSchema,
  /** The ask's id, as the computer's status lists it under the run. */
  askId: RelayRequestIdSchema,
  inputDigest: z.string().regex(/^[0-9a-f]{64}$/),
  response: WireTurnAnswerSchema,
});

/** See {@link TurnAnswerRequestSchema}. */
export type TurnAnswerRequest = z.infer<typeof TurnAnswerRequestSchema>;

/** `sessions.end { sessionIds }`: end these chats' warm processes and background work. */
export const SessionsEndRequestSchema = z.strictObject({
  op: z.literal('sessions.end'),
  sessionIds: z.array(RelaySessionIdSchema).min(1).max(SESSIONS_END_MAX),
});

/** See {@link SessionsEndRequestSchema}. */
export type SessionsEndRequest = z.infer<typeof SessionsEndRequestSchema>;

/** One of the three, as the home sends it. */
export type TurnControlRequest = TurnStopRequest | TurnAnswerRequest | SessionsEndRequest;

/** A `turn.stop`, `turn.answer` or `sessions.end` inside a request frame. */
export const TurnControlFrameSchema = z.strictObject({
  type: z.literal('request'),
  id: RelayRequestIdSchema,
  request: z.discriminatedUnion('op', [
    TurnStopRequestSchema,
    TurnAnswerRequestSchema,
    SessionsEndRequestSchema,
  ]),
});

/** See {@link TurnControlFrameSchema}. */
export type TurnControlFrame = z.infer<typeof TurnControlFrameSchema>;

/** Every turn request the home sends a computer: the start, and the three above. */
export type TurnRequestFrame = TurnStartFrame | TurnControlFrame;

/** The answer to a `turn.answer`: whether the computer applied it. */
export const TurnAnswerAnswerSchema = z.strictObject({ ok: z.boolean() });

/** The answer to a `sessions.end`: the chats the computer ended. */
export const SessionsEndAnswerSchema = z.strictObject({
  ended: z.array(RelaySessionIdSchema).max(SESSIONS_END_MAX),
});

/**
 * Encode one `turn.stop`, `turn.answer` or `sessions.end` frame, checked
 * against the schema the computer decodes with, or `null` when it cannot go out.
 *
 * @param id - The request id.
 * @param request - The request.
 */
export function encodeTurnControlFrame(id: string, request: TurnControlRequest): string | null {
  const parsed = TurnControlFrameSchema.safeParse({ type: 'request', id, request });
  return parsed.success ? JSON.stringify(parsed.data) : null;
}

/**
 * The computer's answer to a `turn.stop`, `turn.answer` or `sessions.end`, or
 * `null` when the body is not one. A `sessions.end` answer naming a chat it
 * was not asked about is not one.
 *
 * @param request - What was sent.
 * @param body - The `result` frame's body.
 */
export function parseTurnControlAnswer(
  request: TurnStopRequest
): (body: unknown) => InterruptReceipt | null;
export function parseTurnControlAnswer(
  request: TurnAnswerRequest
): (body: unknown) => { ok: boolean } | null;
export function parseTurnControlAnswer(
  request: SessionsEndRequest
): (body: unknown) => { ended: string[] } | null;
export function parseTurnControlAnswer(request: TurnControlRequest) {
  return (body: unknown): unknown => {
    if (request.op === 'turn.stop') {
      const receipt = z.strictObject(InterruptReceiptSchema.shape).safeParse(body);
      return receipt.success ? receipt.data : null;
    }
    if (request.op === 'turn.answer') {
      const answer = TurnAnswerAnswerSchema.safeParse(body);
      return answer.success ? answer.data : null;
    }
    const answer = SessionsEndAnswerSchema.safeParse(body);
    if (!answer.success) return null;
    const asked = new Set(request.sessionIds);
    return answer.data.ended.every((id) => asked.has(id)) ? answer.data : null;
  };
}
