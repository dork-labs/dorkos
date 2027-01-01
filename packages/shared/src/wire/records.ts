/**
 * `records.put` and `run.fact`, what an agent computer reports to its home, and
 * `asks.raise`, a decision it asks a person for
 * (spec `space-computer-contract` §5, §5.7 and §7.2, step W14).
 *
 * Each report is a call the computer sends from its outbox, one at a time per run,
 * the next only after the last was answered. Each carries a ULID `id` made on
 * the computer and the `bootId` of the boot that made it, which may be an
 * earlier boot than the connection's: an entry left in the outbox is sent
 * again, with the same id, after a restart. The home writes each `id` once,
 * keyed by the computer, the boot and the id, and answers every one the same
 * way, {@link WireReportAnswerSchema}: written, refused or a repeat, so no
 * answer tells a computer which check it failed.
 *
 * The frame carries the record or the fact as bounded JSON, and the home
 * parses it strictly before anything is written: the record with
 * `ComputerRecordSchema` (`computer-records.ts`), the fact with
 * `WireRunFactSchema` (`wire/turns.ts`). Those schemas import the turn port,
 * which imports the agent-computer protocol, so the frame cannot name them
 * without a cycle. Nothing in a report names its computer or its actor's
 * person: the home takes the computer from the proven connection.
 *
 * @module shared/wire/records
 */
import { z } from 'zod';
import { JsonObjectSchema, withJsonBounds } from '../bounded-json.js';
import { AskRequestSchema } from '../computer-asks.js';
import { AGENT_ID_PATTERN } from '../dork-ref.js';

/** Most serialized UTF-8 bytes of one record or fact. A record's own fields are capped well under it. */
export const WIRE_REPORT_MAX_BYTES = 256 * 1024;

/** Deepest nesting of a report's JSON; the top level is depth 0. */
const WIRE_REPORT_MAX_DEPTH = 32;

/** A ULID: a report's id, and the boot that made it. */
const UlidSchema = z.string().regex(AGENT_ID_PATTERN);

/** A record or a fact, measured in bytes and depth before it is parsed. */
const ReportBodySchema = withJsonBounds(JsonObjectSchema, {
  maxBytes: WIRE_REPORT_MAX_BYTES,
  maxDepth: WIRE_REPORT_MAX_DEPTH,
});

/** One computer record, reported (feature `records.put`). */
export const RecordsPutCallSchema = z.strictObject({
  op: z.literal('records.put'),
  id: UlidSchema,
  bootId: UlidSchema,
  record: ReportBodySchema,
});

/** See {@link RecordsPutCallSchema}. */
export type RecordsPutCall = z.infer<typeof RecordsPutCallSchema>;

/** One run fact, reported (feature `run.fact`). */
export const RunFactCallSchema = z.strictObject({
  op: z.literal('run.fact'),
  id: UlidSchema,
  bootId: UlidSchema,
  fact: ReportBodySchema,
});

/** See {@link RunFactCallSchema}. */
export type RunFactCall = z.infer<typeof RunFactCallSchema>;

/** Most serialized UTF-8 bytes of one ask: a card's detail (a diff, a file) is its largest part. */
export const WIRE_ASK_MAX_BYTES = 256 * 1024;

/**
 * One ask for a person's decision (feature `asks.raise`): a held call,
 * answered only once the card is decided. Its `id` is a ULID made on the
 * computer; the home keys the card by the proven computer, its boot and that
 * id, so a repeat of the same id joins the card already waiting. The ask's
 * own words are the computer's: whatever shows the card must clean them and
 * label it with the computer's name (Security, W14 design Should 3). Until
 * that decider exists the home shows no card for another computer's ask.
 */
export const AsksRaiseCallSchema = z.strictObject({
  op: z.literal('asks.raise'),
  id: UlidSchema,
  ask: withJsonBounds(AskRequestSchema, {
    maxBytes: WIRE_ASK_MAX_BYTES,
    maxDepth: WIRE_REPORT_MAX_DEPTH,
  }),
});

/** See {@link AsksRaiseCallSchema}. */
export type AsksRaiseCall = z.infer<typeof AsksRaiseCallSchema>;

/**
 * The home's one answer to a report: it has this id now, so the computer
 * deletes the entry and never sends it again.
 */
export const WireReportAnswerSchema = z.strictObject({ ok: z.literal(true) });

/**
 * The code of a report the home will know the answer to in a moment: the computer sends it again
 * soon, rather than ever later. A computer that does not know the code only waits longer.
 */
export const WIRE_REPORT_SOON = 'ask_again_soon';

/** See {@link WireReportAnswerSchema}. */
export type WireReportAnswer = z.infer<typeof WireReportAnswerSchema>;
