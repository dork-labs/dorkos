/**
 * The mark record kind (spec `computer-side-starts-alone` §5.5): a turn's
 * marks, as computer code raises or carries them today, on its run or chat.
 *
 * A mark record only adds. Nothing here clears a mark: a room turn's words
 * are recorded only when they came from outside, a carried level merges into
 * the stricter of the two levels, never replacing what the new id holds, and a
 * teammate turn's cost only counts up. A turn's own level is not a record:
 * the space builds it.
 *
 * @module shared/computer-records/marks
 */
import { z } from 'zod';
import { RecordChatIdSchema, recordBase, ShortTextSchema } from './base.js';

/** A name a source carries: a tool, a server, a host. Never text that was read. */
const NameSchema = ShortTextSchema.optional();

/**
 * Where outside text came from, as `markRunningTurnOutsider` keeps it (`ReadMarkSource`), with the
 * names the mark record writes (spec `fewer-asks` §5.1). `tool` is the kind an older computer
 * sends for any runtime tool; the space reads it as unknown.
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
  }),
  z.strictObject({ kind: z.literal('web'), tool: NameSchema, host: NameSchema }),
  z.strictObject({ kind: z.literal('mcp'), tool: NameSchema, server: NameSchema }),
  z.strictObject({
    kind: z.literal('file-place'),
    tool: NameSchema,
    place: z.enum(['temp', 'own-folder-in-temp', 'downloads', 'room-attachments']).optional(),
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
  /** The running turn read outside text (`markRunningTurnOutsider`). */
  z.strictObject({ mark: z.literal('outsider'), source: ReadSourceSchema.optional() }),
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

/** One mark on a run's or a chat's turn. */
export const MarkRaisedRecordSchema = z.strictObject({
  ...recordBase('mark_raised'),
  raised: MarkSchema,
});
