/**
 * The `bound` run fact (spec `computer-side-starts-alone` §5.1, C10-2): a turn
 * opened a loopback binding for its DorkOS tools. Kept beside `turn-port.ts`,
 * which lists it in `RunFactSchema` and says what it means.
 *
 * @module shared/run-fact-bound
 */
import { z } from 'zod';
import { RelayAgentIdSchema } from './session-relay.js';

/**
 * Names the chat, not a run, because no runtime knows its run. The binding is
 * the id of its row, never the bearer. `openedAt` is when the binding began to
 * open, in epoch ms.
 */
export const BoundRunFactSchema = z.strictObject({
  kind: z.literal('bound'),
  sessionId: z.string().min(1).max(200),
  agentId: RelayAgentIdSchema,
  turnBindingId: z.string().min(1).max(200),
  openedAt: z.number().int().nonnegative(),
});
