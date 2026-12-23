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
 * @module shared/wire/turns
 */
import { z } from 'zod';
import { TurnPromptFactsSchema } from '../agent-facts.js';
import { jsonByteLength } from '../bounded-json.js';
import { RelayRequestIdSchema, SESSION_RELAY_MAX_INNER_FRAME_BYTES } from '../session-relay.js';
import { AGENT_COMPUTER_MAX_BODY_BYTES } from '../session-relay-agent-computer.js';
import { RunFactSchema, TurnStartAnswerSchema, TurnStartRequestSchema } from '../turn-port.js';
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
  'continuationHold',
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
