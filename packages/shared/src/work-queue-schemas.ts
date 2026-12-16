/**
 * Zod schemas for an agent's work queue (DOR-3462): its settings, which govern its
 * to-do turns (on or off, and how many run at once; ADR 261214-165920). The work
 * itself is the agent's to-dos; the queue holds no items of its own (DOR-5704).
 *
 * @module shared/work-queue-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/** The most chats a queue's target may ask for, the same top as `runtimes.maxAgentChats`. */
export const WORK_QUEUE_TARGET_MAX = 64;

/**
 * What holds every to-do turn of an agent right now: the install stop, the agent
 * paused, or the agent gone. Null when nothing does. Read when the queue is read.
 */
export const WorkQueueHoldSchema = z
  .enum(['stopped', 'agent-paused', 'agent-missing'])
  .openapi('WorkQueueHold');

/** A hold on a queue. */
export type WorkQueueHold = z.infer<typeof WorkQueueHoldSchema>;

/** One agent's queue, as a reader sees it. */
export const WorkQueueSchema = z
  .object({
    agentId: z.string(),
    /** Whether its to-dos start on their own. On by default; off is how a person pauses it. */
    enabled: z.boolean(),
    /** How many of its to-do turns may run at once. */
    target: z.number().int(),
    /** Whether a person stopped every queue on this install. */
    allStopped: z.boolean(),
    /** What is stopping the next start, or null. */
    hold: WorkQueueHoldSchema.nullable(),
  })
  .openapi('WorkQueue');

/** One agent's queue. */
export type WorkQueue = z.infer<typeof WorkQueueSchema>;

/**
 * Whether a queue change changes anything: at least one of its fields is sent.
 * Shared by every schema that carries a change, so they refuse the same body.
 *
 * @param body - The change's fields.
 */
export function changesWorkQueue(body: {
  enabled?: boolean | undefined;
  target?: number | undefined;
}): boolean {
  return body.enabled !== undefined || body.target !== undefined;
}

/** What {@link changesWorkQueue} refuses with. */
export const WORK_QUEUE_CHANGE_REQUIRED = 'Send enabled or target.';

/** Changing how a queue runs: a person's call. */
export const UpdateWorkQueueRequestSchema = z
  .object({
    enabled: z.boolean().optional(),
    target: z.number().int().min(1).max(WORK_QUEUE_TARGET_MAX).optional(),
  })
  .refine(changesWorkQueue, { message: WORK_QUEUE_CHANGE_REQUIRED })
  .openapi('UpdateWorkQueueRequest');

/** Changing how a queue runs. */
export type UpdateWorkQueueRequest = z.infer<typeof UpdateWorkQueueRequestSchema>;

/** Stopping or restarting every queue on this install: a person's call. */
export const SetWorkQueuesStoppedRequestSchema = z
  .object({ stopped: z.boolean() })
  .openapi('SetWorkQueuesStoppedRequest');

/** Stopping or restarting every queue on this install. */
export type SetWorkQueuesStoppedRequest = z.infer<typeof SetWorkQueuesStoppedRequestSchema>;
