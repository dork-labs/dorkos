/**
 * The mark record kinds (spec `computer-side-starts-alone` §5.5): a turn's
 * marks, as computer code raises or carries them today, on its run or chat.
 *
 * A mark record only adds. Nothing here clears a mark: a room turn's words
 * are recorded only when they came from outside, a carried level merges into
 * the stricter of the two levels, never replacing what the new id holds, and a
 * teammate turn's cost only counts up. A turn's own level is not a record:
 * the space builds it. A refusal a mark caused (`mark_refused`) is its own kind.
 *
 * @module shared/computer-records/marks
 */
import { z } from 'zod';
import {
  RecordChatIdSchema,
  recordBase,
  RecordIdSchema,
  RecordPathSchema,
  ShortTextSchema,
} from './base.js';

/** A name a source carries: a tool, a server, a host. Never text that was read. */
const NameSchema = ShortTextSchema.optional();

/**
 * Where outside text came from, as `markRunningTurnOutsider` keeps it (`ReadMarkSource`), with the
 * names the mark record writes (spec `fewer-asks` §5.1). `tool` is the kind an older computer
 * sends for any runtime tool; the space reads it as unknown.
 *
 * `soleHost`, `soleRepo`, `endpoint` and `path` are for the trusted-source check and the tie of a
 * room's file to its post. The space reads them from this Mac's own sink alone and drops them from
 * another computer's record, so a claim can never make a read trusted. None is ever written to a row.
 */
const ReadSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('connector'),
    connectionId: ShortTextSchema,
    toolkit: NameSchema,
    tool: NameSchema,
  }),
  z.strictObject({
    kind: z.literal('shell-network'),
    tool: NameSchema,
    verb: NameSchema,
    host: NameSchema,
    repo: NameSchema,
    soleHost: z.literal(true).optional(),
    soleRepo: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal('web'),
    tool: NameSchema,
    host: NameSchema,
    soleHost: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal('mcp'),
    tool: NameSchema,
    server: NameSchema,
    /** The fingerprint of the endpoint the launch reported: SHA-256 hex, never an address. */
    endpoint: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal('file-place'),
    tool: NameSchema,
    place: z.enum(['temp', 'own-folder-in-temp', 'downloads', 'room-attachments']).optional(),
    path: RecordPathSchema.optional(),
  }),
  z.strictObject({
    kind: z.enum(['room', 'chat', 'tool', 'dorkos-tool', 'memory']),
    tool: NameSchema,
  }),
  z.strictObject({
    kind: z.literal('unknown'),
    tool: NameSchema,
    reason: z.literal('pre-upgrade-beat-record').optional(),
  }),
]);

/** Which mark, and what it says. */
const MarkSchema = z.discriminatedUnion('mark', [
  /**
   * The running turn read outside text (`markRunningTurnOutsider`). With the tool call's id, a room's
   * posted file may stand for its post's sources until `read_ended` checks it again.
   */
  z.strictObject({
    mark: z.literal('outsider'),
    source: ReadSourceSchema.optional(),
    callId: ShortTextSchema.optional(),
  }),
  /** A tool call that read a room's file is over: the space checks the file did not change. */
  z.strictObject({ mark: z.literal('read_ended'), callId: ShortTextSchema }),
  /**
   * A chat a person cleared of its launcher's mark read a file that changed since: the space adds
   * the launcher's sources from its own record, never from this one.
   */
  z.strictObject({ mark: z.literal('cleared_read') }),
  /** The chat's turn read outside text from a stream (`markChatTurnOutsideText`). */
  z.strictObject({ mark: z.literal('outside_text') }),
  /** A room turn answered words from outside this machine (`noteRoomTurnWords(id, true)`). */
  z.strictObject({ mark: z.literal('room_words') }),
  /** A chat's level carried to the id it goes by now, merged into the stricter. */
  z.strictObject({
    mark: z.literal('alias_level'),
    fromChatId: RecordChatIdSchema,
    toChatId: RecordChatIdSchema,
  }),
  /** What a turn a teammate's words reached cost; the rooms come from the run's own marks. */
  z.strictObject({
    mark: z.literal('teammate_meter'),
    costUsd: z.number().finite().nonnegative().optional(),
  }),
]);

/** The marks that say nothing of outside words. */
const OTHER_MARKS: readonly unknown[] = ['read_ended', 'alias_level', 'teammate_meter'];

/**
 * Whether a record that did not parse, or was not written, may say a turn read
 * words from outside: a mark that is not one known to say something else. A
 * mark a newer computer named, or one with nothing readable in it, counts.
 *
 * @param record - The record, as it came.
 */
export function mayRaiseOutsideMark(record: unknown): boolean {
  if (typeof record !== 'object' || record === null) return false;
  const { kind, raised } = record as { kind?: unknown; raised?: { mark?: unknown } | null };
  return kind === 'mark_raised' && !OTHER_MARKS.includes(raised?.mark);
}

/** One mark on a run's or a chat's turn. */
export const MarkRaisedRecordSchema = z.strictObject({
  ...recordBase('mark_raised'),
  raised: MarkSchema,
  /** The tool must not run unless the mark is placed: a refusal is raised, never only logged. */
  required: z.literal(true).optional(),
});

/**
 * The gates that run on the computer and refuse because a turn is marked, or, for `unmarked-read`,
 * because its turn could not be marked for what the call would read.
 */
export const ComputerMarkGateSchema = z.enum(['never-ask', 'held-folders', 'unmarked-read']);

/**
 * One tool call a computer-side gate refused because of a mark, for a
 * `turn.mark_refused` row. It names the gate from a closed list and the tool by
 * its id, or a digest when its name is not one: never its input, a path or a
 * sentence. The agent is the run's, so a record names a run.
 */
export const MarkRefusedRecordSchema = z.strictObject({
  ...recordBase('mark_refused'),
  gate: ComputerMarkGateSchema,
  toolRef: RecordIdSchema.max(160),
});
