/**
 * The chat record kinds (spec `computer-side-starts-alone` §5.5): a room
 * seat's failed turn, a message that is not a beat, a chat's re-key, and the
 * marks a renamed chat keeps.
 *
 * @module shared/computer-records/chat
 */
import { z } from 'zod';
import { RunIdSchema } from '../turn-port.js';
import { RecordChatIdSchema, recordBase, RecordPathSchema, ShortTextSchema } from './base.js';

/** A room chat's failed turn, kept for one recovery (`recordFailedSeatTurn`); its agent is the record's. */
export const SeatFailedRecordSchema = z.strictObject({
  ...recordBase('seat_failed'),
  chatId: RecordChatIdSchema,
  dispatchId: ShortTextSchema,
  entryId: ShortTextSchema,
  /** The account folder the turn ran on. */
  root: RecordPathSchema,
  inference: z.enum(['credits', 'own-account']),
  billing: z.enum(['subscription', 'per-token']),
});

/** A message in the chat that is not a beat (`noteNonBeatMessage`). */
export const BeatNotedRecordSchema = z.strictObject({
  ...recordBase('beat_noted'),
  chatId: RecordChatIdSchema,
});

/**
 * A chat's id changed: the space side moves its own rows from one id to the
 * other. `required` is a re-key that must hold or roll back whole.
 */
export const ChatRekeyedRecordSchema = z.strictObject({
  ...recordBase('chat_rekeyed'),
  fromChatId: RecordChatIdSchema,
  toChatId: RecordChatIdSchema,
  required: z.boolean(),
});

/**
 * A runtime renamed the chat a run is in, so its turn's level and marks follow
 * to the id it goes by now. The space decides from its own records that the
 * old id is the run's chat and the new one is unknown or the same chat's, and
 * merges into the stricter of the two; the old id keeps what it holds.
 */
export const ChatRenamedRecordSchema = z.strictObject({
  ...recordBase('chat_renamed'),
  runId: RunIdSchema,
  fromChatId: RecordChatIdSchema,
  toChatId: RecordChatIdSchema,
});
