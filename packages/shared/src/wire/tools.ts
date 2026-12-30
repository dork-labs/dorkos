/**
 * DorkOS tools over the wire (spec `space-computer-contract` §5 and §5.3,
 * steps W7 and W12): the `cancel` frame, and the fields `tools.list` and
 * `tools.call` carry beyond their base shapes.
 *
 * **Giving up a call (W7, `call.cancel`).** The side that made a call or
 * request sends `cancel { id }` when it gives it up: the computer when its
 * runtime gives up a tool call, the home when it gives up a `kit.call`. The
 * side running it aborts the work's signal. Nothing is undone: a call that
 * already ran keeps its effect, and its answer is still sent, which is what
 * frees its place in the channel's limits. A `cancel` for an id that is not
 * running is ignored. Neither side sends one unless both named `call.cancel`.
 *
 * **The tools fields (W12).** Each optional field rides only under the feature
 * that brings it in ({@link WIRE_TOOLS_FEATURE_FIELDS}); a frame carrying a
 * field whose feature was not agreed is refused like any frame outside the
 * agreed set ({@link wireToolsFieldOutsideAgreed}).
 *
 * - `runId`, `backgroundWorkId` (`tools.call.run`): the run the list or call
 *   belongs to. A computer always knows its turn, so over the wire no run is
 *   ever inferred: a call without `runId` is refused by the home.
 * - `marks` (`tools.call.marks`): the computer's outsider mark for the run
 *   now. The home only ever adds it to the run's own marks, never takes one
 *   away.
 * - `turnFacts` (`tools.call.facts`): live facts of the turn, which the home
 *   may use only to make a call stricter, never looser (signed by Security).
 * - `exposure` on each listed tool (`tools.list.exposure`) and `toolsVersion`
 *   on the list (`tools.list`): how a tool is listed, and which list it was.
 * - `images` on an `ok` answer (`tools.call.images`), inside the one output
 *   bound together with the output.
 *
 * {@link wireToolsFieldOutsideAgreed} checks what a computer sends (the call
 * side). The answer-side fields go only from the home, which leaves out a
 * feature's fields for a computer that did not name it.
 *
 * Nothing here can carry a token, a bearer, a header, an address or a folder
 * of the home: every object is strict, and every string a computer sends is a
 * bounded id of word characters, dots, colons and dashes.
 *
 * This file imports only `session-relay.ts` and `dork-ref.ts`, so the
 * agent-computer schemas and the tools port can both import it.
 *
 * @module shared/wire/tools
 */
import { z } from 'zod';
import { AGENT_ID_PATTERN } from '../dork-ref.js';
import { RelayRequestIdSchema } from '../session-relay.js';
import type { AgentComputerFeature } from './features.js';

/** Give up the call or request with this id. Never answered. */
export const RelayCancelFrameSchema = z.strictObject({
  type: z.literal('cancel'),
  id: RelayRequestIdSchema,
});

/**
 * One piece of background work, by the id its runtime gave it when it started
 * (`BackgroundTaskStartedEventSchema.taskId`). Registered with its run before
 * any call may name it (`computer-side-starts-alone` §5.1, condition 1).
 */
export const BackgroundWorkIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\w.:-]+$/);

/**
 * A run, by its ULID. The same rule as `RunIdSchema` in `turn-port.ts`, spelled
 * here so this file stays out of `turn-port.ts`'s import graph (which imports
 * the agent-computer schemas, which import this file).
 */
const WireRunIdSchema = z.string().regex(AGENT_ID_PATTERN);

/**
 * The computer's marks for the run now (`tools.call.marks`). Only the outsider
 * mark crosses, and only as `true`; `{}` says the computer raised nothing, which
 * never takes away a mark the home holds. The home decides a call without
 * `marks` as a marked turn's, for that call alone.
 * A teammate mark never crosses. It names rooms whose spaces a turn is counted
 * against, so a computer naming one could spend another space's limits; the
 * home keeps the run's teammate chain from the run's own origin.
 *
 * @public DOR-5291 (W12 PR 2 calls it)
 */
export const WireToolMarksSchema = z.strictObject({
  outsider: z.literal(true).optional(),
});

/**
 * See {@link WireToolMarksSchema}.
 *
 * @public DOR-5291 (W12 PR 2 calls it)
 */
export type WireToolMarks = z.infer<typeof WireToolMarksSchema>;

/**
 * Live facts of the turn a call comes from (`tools.call.facts`). The home uses
 * each only to make the call stricter: `unattended: true` means nobody can
 * answer a card now, so a call that would ask gets the check-back answer at
 * once; `mode` is the runtime's permission mode, read only when it is a mode
 * that lets less through than the run's level.
 *
 * @public DOR-5291 (W12 PR 2 calls it)
 */
export const WireTurnFactsSchema = z.strictObject({
  unattended: z.boolean(),
  holdsConnection: z.boolean(),
  mode: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[\w.:-]+$/),
});

/**
 * See {@link WireTurnFactsSchema}.
 *
 * @public DOR-5291 (W12 PR 2 calls it)
 */
export type WireTurnFacts = z.infer<typeof WireTurnFactsSchema>;

/** The fields `tools.call.run` adds to `tools.list` and `tools.call`. */
export const wireToolsRunFields = {
  runId: WireRunIdSchema.optional(),
  backgroundWorkId: BackgroundWorkIdSchema.optional(),
};

/** The fields `tools.call.marks` and `tools.call.facts` add to `tools.call`. */
export const wireToolsCallFields = {
  marks: WireToolMarksSchema.optional(),
  turnFacts: WireTurnFactsSchema.optional(),
};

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

/**
 * Which list a `tools.list` answer is: a digest the home makes of the listed
 * names and inputs, the same value a rules copy names.
 */
export const ToolsVersionSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\w.:-]+$/);

/** One picture a tool answered with (feature `tools.call.images`), as base64 bytes. */
export const ToolImageSchema = z.strictObject({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
  data: z.string().min(1).base64(),
});

/** See {@link ToolImageSchema}. */
export type ToolImage = z.infer<typeof ToolImageSchema>;

/** At most this many pictures in one answer. */
export const WIRE_TOOL_MAX_IMAGES = 8;

/**
 * At most this many of one computer's calls wait on a person at once. A call past it that
 * needs a yes gets the check-back answer at once and holds no place past its answer.
 */
export const AGENT_COMPUTER_MAX_HELD_CALLS = 8;

/**
 * How a `tools.call` ends when the home cannot run or finish it, by its answer's `code`. Each
 * is an `ok: false` answer; a repeat of the same call gets the same one.
 *
 * - `call_interrupted`: the home restarted while the call ran, so whether its tool ran is not
 *   known. The home runs nothing again for that id.
 * - `call_abandoned`: a later boot of the computer, or its unlinking, ended the call.
 * - `call_out_of_window`: the call's id was made longer ago than the home keeps a call's
 *   receipt, or too far ahead of the home's clock, so the home cannot take it once.
 * - `call_answer_not_kept`: a repeat of a call that ran, whose answer was too large to keep, so
 *   what it answered is not known. The home runs nothing again for that id.
 * - `call_answer_withheld`: the call ran, and the computer has yet to say it holds the rules its
 *   answer brings. The one ending that can change: a repeat gets the answer once it has.
 */
export const WIRE_TOOL_CALL_ENDINGS = {
  call_interrupted: 'DorkOS restarted while this call ran. Check before trying again.',
  call_abandoned: 'This call ended because its computer restarted or was unlinked.',
  call_out_of_window: 'This call is too old, or dated ahead of this home, so it does not run.',
  call_answer_not_kept:
    'This call ran, but its answer was too large to keep. Check before trying again.',
  call_answer_withheld:
    'This call ran, but its answer could not be handed over. Check before trying again.',
} as const;

/**
 * The optional fields each tools feature adds, beyond the wire's base shapes,
 * by where they ride. A sender drops a feature's fields for a peer that did not
 * name it; a receiver refuses a frame that carries one.
 *
 * @public DOR-5291 (W12 PR 2 calls it)
 */
export const WIRE_TOOLS_FEATURE_FIELDS = {
  'tools.call.run': { call: ['runId', 'backgroundWorkId'], list: ['runId', 'backgroundWorkId'] },
  'tools.call.marks': { call: ['marks'] },
  'tools.call.facts': { call: ['turnFacts'] },
} as const;

/**
 * The first feature a `tools.list` or `tools.call` names a field of without
 * both sides having agreed it, or `null` when every field it carries is agreed.
 *
 * @param call - The decoded call: its `op` and its fields.
 * @param agreed - The features both sides named.
 *
 * @public DOR-5291 (W12 PR 2 calls it)
 */
export function wireToolsFieldOutsideAgreed(
  call: { readonly op: string } & Readonly<Record<string, unknown>>,
  agreed: readonly AgentComputerFeature[]
): keyof typeof WIRE_TOOLS_FEATURE_FIELDS | null {
  const where = call.op === 'tools.call' ? 'call' : call.op === 'tools.list' ? 'list' : null;
  if (where === null) return null;
  for (const [feature, fields] of Object.entries(WIRE_TOOLS_FEATURE_FIELDS)) {
    const named: readonly string[] =
      (fields as Partial<Record<string, readonly string[]>>)[where] ?? [];
    if (agreed.includes(feature as AgentComputerFeature)) continue;
    if (named.some((field) => call[field] !== undefined)) {
      return feature as keyof typeof WIRE_TOOLS_FEATURE_FIELDS;
    }
  }
  return null;
}
