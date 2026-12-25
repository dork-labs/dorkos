/**
 * A chat carried over to another account, as the computer that moved it
 * reports it (Security's C6 ruling, C23b part 2b). Today's writer names "You"
 * for a person's move; a computer cannot name a person, so the record carries
 * no person field. A person's move carries only the request id the space gave
 * it when the person asked; the space checks the record against what it bound
 * that id to (the chat, its agent, the target, one carry-over) before it names
 * the person. Anything else is the chat's agent's, or DorkOS's own.
 *
 * @module shared/computer-records/carry-over
 */
import { z } from 'zod';
import { RecordChatIdSchema, recordBase, RecordIdSchema, ShortTextSchema } from './base.js';

/** Who moved the chat, as the computer saw it: a request (by its id), the account advisor, or DorkOS. */
const CarriedBySchema = z.enum(['request', 'advisor', 'dorkos']);

/** One chat carried over, by ids only: the space writes the line from its own data. */
export const ChatCarriedOverRecordSchema = z
  .strictObject({
    ...recordBase('chat_carried_over'),
    /** The chat that ran out. */
    chatId: RecordChatIdSchema,
    /** The chat that goes on with the work. */
    toChatId: RecordChatIdSchema,
    fromAccountId: ShortTextSchema.nullable(),
    toAccountId: ShortTextSchema,
    /** The runtime the new chat runs on, when not the source's. */
    toRuntime: ShortTextSchema.optional(),
    by: CarriedBySchema,
    /** The space's id for a person's request: only on `request`. */
    requestId: RecordIdSchema.optional(),
    /** The advisor's extension id: only on `advisor`. */
    advisorId: RecordIdSchema.optional(),
  })
  .refine((record) => record.requestId === undefined || record.by === 'request', {
    path: ['requestId'],
    message: 'only a request names a request id',
  })
  .refine((record) => record.advisorId === undefined || record.by === 'advisor', {
    path: ['advisorId'],
    message: 'only the advisor names an advisor',
  });
