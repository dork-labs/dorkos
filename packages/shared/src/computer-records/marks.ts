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

/** Where outside text came from, as `markRunningTurnOutsider` keeps it (`ReadMarkSource`). */
const ReadSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('connector'), connectionId: ShortTextSchema }),
  z.strictObject({
    kind: z.enum(['room', 'chat', 'tool', 'dorkos-tool', 'memory', 'unknown']),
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
