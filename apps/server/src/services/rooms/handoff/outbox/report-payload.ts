/**
 * What a saved report holds, and the check every read of one passes. The store is
 * `report-outbox-store.ts`.
 *
 * @module services/rooms/handoff/outbox/report-payload
 */
import { z } from 'zod';
import { TurnPermissionCeilingSchema } from '@dorkos/shared/turn-port';

const marks = z
  .object({
    outsider: z.literal(true).optional(),
    teammate: z
      .array(z.object({ roomId: z.string().min(1), authorId: z.string().min(1) }).strict())
      .readonly()
      .optional(),
  })
  .strict();
/** The chat a report is bound to, as it was when the report was saved. */
export const epoch = z
  .object({
    createdAt: z.string().datetime({ offset: true }),
    agentId: z.string().min(1),
    agentPath: z.string().min(1),
    runtime: z.string().min(1),
  })
  .strict();
/** The saved report, as `room_report_outbox.payload_json` holds it. */
export const payload = z
  .object({
    version: z.literal(1),
    kind: z.enum(['turn', 'waiting', 'startup']),
    reason: z.enum([
      'finished',
      'failed',
      'stopped',
      'limit',
      'needs-you',
      'holding',
      'never-started',
    ]),
    window: z
      .object({ from: z.number().finite().optional(), to: z.number().finite().optional() })
      .strict(),
    marks,
    outsideWords: z.boolean(),
    // Who started the chain of every turn it speaks for; a report saved before it was kept has none.
    chainOrigin: z.enum(['team', 'stranger', 'unknown']).optional(),
    /** The limit of the API key whose work the turn did, when a key's was behind it. */
    keyLimit: TurnPermissionCeilingSchema.optional(),
    // An unbound startup can only leave a notice, never authorize a delivery.
    source: epoch.nullable(),
    parent: epoch,
    seat: z.union([
      z.null(),
      z.literal('unavailable'),
      z
        .object({
          roomId: z.string().min(1),
          authorId: z.string().min(1),
          joinedAt: z.string().datetime({ offset: true }),
          agentPath: z.string().min(1),
        })
        .strict(),
    ]),
    attempt: z.number().int().nonnegative(),
    retryAt: z.number().finite().optional(),
    detail: z.string().optional(),
    earliestFrom: z.number().finite().optional(),
    since: z.number().finite(),
    message: z.string().optional(),
    /** A wait's own card, and when to look at it again, for a boot that has only this row. */
    wait: z
      .object({
        key: z.string().min(1),
        card: z.string().min(1).optional(),
        dueAt: z.number().finite().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (saved) =>
      saved.source !== null || (saved.kind === 'startup' && saved.reason === 'never-started'),
    'Only a startup failure may lack a bound source.'
  );
/** A saved report. */
export type SavedReport = z.infer<typeof payload>;
/**
 * What a report's words may hold: the marks they were written under, outside words, who started
 * the chain they come from, and a key's limit.
 */
export type ReportCarry = Pick<SavedReport, 'marks' | 'outsideWords' | 'chainOrigin' | 'keyLimit'>;
