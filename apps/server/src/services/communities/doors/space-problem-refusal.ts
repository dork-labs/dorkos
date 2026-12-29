/**
 * A refusal about a space that the server built in full, sent as its route sent it (DOR-4978): a
 * failure's status, code, sentence and wait depend on what the space answered
 * (`connection-problem.ts`), so no fixed list on the capability could hold them. The handler throws
 * {@link spaceProblemError}, and its `httpErrors` declares {@link SPACE_PROBLEM_REBUILDS}, which
 * reads the problem back through the schema here, so nothing else of the refusal is sent.
 *
 * @module services/communities/doors/space-problem-refusal
 */
import { z } from 'zod';
import { PROBLEM_CODES, type Problem, type ProblemCode } from '@dorkos/shared/problem';

import {
  CapabilityToolError,
  type CapabilityHttpErrorStatus,
} from '../../core/capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../../core/capabilities/declarations/refusal-sentences.js';

/** The refusal's tool code; its problem rides beside it. */
const SPACE_REFUSED = 'SPACE_REFUSED';

/** The statuses a refusal about a space is documented with, and so may be sent with. */
const SPACE_REFUSAL_STATUSES = [
  400, 403, 404, 409, 410, 412, 413, 415, 423, 426, 429, 502, 503,
] as const satisfies readonly CapabilityHttpErrorStatus[];

type SpaceRefusalStatus = (typeof SPACE_REFUSAL_STATUSES)[number];

/** Whether a status is one of {@link SPACE_REFUSAL_STATUSES}. */
function isDocumented(status: unknown): status is SpaceRefusalStatus {
  return SPACE_REFUSAL_STATUSES.some((known) => known === status);
}

/** The refusal's problem, as the mount may send it: nothing this schema does not read. */
const RefusalSchema = z.object({
  problem: z.object({
    status: z.custom<SpaceRefusalStatus>(isDocumented),
    code: z.custom<ProblemCode>(
      (code) => typeof code === 'string' && Object.hasOwn(PROBLEM_CODES, code)
    ),
    detail: z.string().min(1),
    /** How long the space's host asked this DorkOS to wait. */
    retryAfterMs: z.number().nonnegative().optional(),
  }),
});

/** The reader a capability declares under one of its `httpErrors` (`rebuilds`). */
export const SPACE_PROBLEM_REBUILDS = {
  [SPACE_REFUSED]: (payload: unknown): RebuiltRefusal | undefined => {
    const read = RefusalSchema.safeParse(payload);
    return read.success ? read.data.problem : undefined;
  },
};

/**
 * The refusal to throw for a problem about a space. A space may refuse with any 4xx it likes; one
 * no route documents goes out as a 400, with the same code and sentence.
 *
 * @param problem - The problem document the route would send.
 */
export function spaceProblemError(problem: Problem): CapabilityToolError {
  const { status, code, detail, title, retryAfterMs } = problem;
  const says = detail ?? title;
  return new CapabilityToolError({
    code: SPACE_REFUSED,
    error: says,
    problem: {
      status: isDocumented(status) ? status : 400,
      code,
      detail: says,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    },
  });
}
