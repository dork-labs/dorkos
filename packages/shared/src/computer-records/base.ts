/**
 * The pieces every computer record shares (spec `computer-side-starts-alone`
 * §5.5): who acted, when, and the run or chat it belongs to. Every string is
 * bounded and every object strict, because every field is a claim (K3).
 *
 * @module shared/computer-records/base
 */
import { z } from 'zod';
import { RelayAgentIdSchema } from '../session-relay.js';
import { RunIdSchema } from '../turn-port.js';

/** Who did what a record reports: an agent, by its Mesh id, or a runtime acting for an agentless chat. */
export const ComputerRecordActorSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('agent'), agentId: RelayAgentIdSchema }),
  z.strictObject({ kind: z.literal('runtime'), runtime: z.string().min(1).max(64) }),
]);

/** See {@link ComputerRecordActorSchema}. */
export type ComputerRecordActor = z.infer<typeof ComputerRecordActorSchema>;

/** Milliseconds since the epoch, on the computer's clock. */
export const ComputerTimeSchema = z.number().int().nonnegative();

/** A chat's id, as the computer keys it. */
export const RecordChatIdSchema = z.string().min(1).max(200);

/** A short label or id: a name, a key, an action id. */
export const ShortTextSchema = z.string().min(1).max(200);

/** One line a person reads (a summary, a sentence). */
export const LineSchema = z.string().min(1).max(2_000);

/** An id or a key, never words: letters, digits and `._:-`. */
export const RecordIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/u);

/** A folder on the computer, such as an agent's home. */
export const RecordPathSchema = z.string().min(1).max(4_096);

/**
 * Plain JSON, at most `maxChars` once serialized: for the few fields whose
 * shape belongs to the writer (a config section, an Activity row's metadata).
 *
 * @param maxChars - The most characters its JSON may take.
 */
export function boundedJson(maxChars: number) {
  return z
    .json()
    .refine((value) => JSON.stringify(value).length <= maxChars, `at most ${maxChars} characters`);
}

/**
 * The fields every record carries: its kind, the actor, the computer's time,
 * and its run when it has one or its chat when it has no run.
 *
 * @param kind - The record's kind.
 */
export function recordBase<K extends string>(kind: K) {
  return {
    kind: z.literal(kind),
    actor: ComputerRecordActorSchema,
    at: ComputerTimeSchema,
    runId: RunIdSchema.optional(),
    chatId: RecordChatIdSchema.optional(),
  };
}
