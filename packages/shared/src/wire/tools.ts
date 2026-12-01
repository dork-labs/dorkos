/**
 * Giving up a call or request (spec `space-computer-contract` §5 and §5.3,
 * step W7, DOR-5288): the `cancel` frame, under the feature `call.cancel`.
 *
 * The side that made a call or request sends `cancel { id }` when it gives it
 * up: the computer when its runtime gives up a tool call, the home when it
 * gives up a `kit.call`. The side running it aborts the work's signal. Nothing
 * is undone: a call that already ran keeps its effect, and its answer is still
 * sent, which is what frees its place in the channel's limits. A `cancel` for
 * an id that is not running is ignored. Neither side sends one unless both
 * named `call.cancel`.
 *
 * @module shared/wire/tools
 */
import { z } from 'zod';
import { RelayRequestIdSchema } from '../session-relay.js';

/** Give up the call or request with this id. Never answered. */
export const RelayCancelFrameSchema = z.strictObject({
  type: z.literal('cancel'),
  id: RelayRequestIdSchema,
});

/** See {@link RelayCancelFrameSchema}. */
export type RelayCancelFrame = z.infer<typeof RelayCancelFrameSchema>;
