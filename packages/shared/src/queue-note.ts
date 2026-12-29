/**
 * What a turn's `queue_note` says about a message that waited in line.
 *
 * @module shared/queue-note
 */
import { z } from 'zod';

/** What a `queue_note` carries: either fact, or both. */
export const QueueNoteDataSchema = z.object({
  /** The person typed it while the agent was busy with the turn before. */
  composedDuringPrevTurn: z.literal(true).optional(),
  /** When they sent it, set only when it waited long (ISO 8601). */
  sentAt: z.string().optional(),
});

/** What a `queue_note` carries. */
export type QueueNoteData = z.infer<typeof QueueNoteDataSchema>;
