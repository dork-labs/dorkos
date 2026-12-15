/**
 * The turn operations over the wire (spec `space-computer-contract` §5.2 and
 * §5.10). Step W14 brings the first: the run fact a computer reports
 * (`run.fact`, framed in `wire/records.ts`); step W15 adds `turn.start`,
 * `turn.stop`, `turn.answer` and `sessions.end` here.
 *
 * @module shared/wire/turns
 */
import type { z } from 'zod';
import { RunFactSchema } from '../turn-port.js';

/**
 * A run fact as another computer may report it: any of the turn port's facts
 * but `bound`. A `bound` fact links a loopback tool binding to a run on the
 * home's own computer, which no other computer may claim (security review of
 * #4929); a computer's tool calls name their run instead (`tools.call.run`).
 */
export const WireRunFactSchema = RunFactSchema.refine((fact) => fact.kind !== 'bound', {
  message: 'A bound fact is only this computer’s own',
  path: ['kind'],
});

/** See {@link WireRunFactSchema}. */
export type WireRunFact = z.infer<typeof WireRunFactSchema>;
