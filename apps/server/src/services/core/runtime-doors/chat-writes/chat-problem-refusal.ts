/**
 * A refusal a moved chat route's own work built in full, sent as the route sent it (DOR-4978):
 * the mode and model gates' sentences name the chat's runtime, a busy chat names who holds it, and
 * an unexpected failure keeps the `/api` chain's answer (`middleware/error-handler.ts`). The work
 * runs on the computer side and answers with the problem; the capability throws
 * {@link chatProblemError}, and its `httpErrors` declares {@link CHAT_PROBLEM_REBUILDS}, which
 * reads the problem back through the schema here, so nothing else of the refusal is sent.
 *
 * @module services/core/runtime-doors/chat-writes/chat-problem-refusal
 */
import { z } from 'zod';
import { PROBLEM_CODES, type Problem, type ProblemCode } from '@dorkos/shared/problem';

import { CapabilityToolError } from '../../capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../../capabilities/declarations/refusal-sentences.js';

/** The refusal's tool code; its problem rides beside it. */
const CHAT_REFUSED = 'CHAT_REFUSED';

/** The members a chat route's problem carries beside its sentence, and nothing else. */
const ExtensionsSchema = z.object({
  /** `agent_paused`: the paused agent. */
  agentId: z.string().optional(),
  /** `session_locked`: which window holds the chat, and since when. */
  lockedBy: z.string().optional(),
  lockedAt: z.string().optional(),
  /** `account_not_allowed_here`: the project and the account it keeps out. */
  projectName: z.string().nullable().optional(),
  accountId: z.string().optional(),
});

/** The refusal's problem, as the mount may send it: nothing this schema does not read. */
const RefusalSchema = z.object({
  problem: z.object({
    status: z.union([
      z.literal(400),
      z.literal(403),
      z.literal(404),
      z.literal(409),
      z.literal(412),
      z.literal(422),
      z.literal(500),
      z.literal(501),
      z.literal(503),
    ]),
    code: z.custom<ProblemCode>(
      (code) => typeof code === 'string' && Object.hasOwn(PROBLEM_CODES, code)
    ),
    // As long as the route said it: a gate's sentence repeats the model id the caller sent.
    detail: z.string().min(1),
    extensions: ExtensionsSchema.optional(),
  }),
});

/** The reader a capability declares under one of its `httpErrors` (`rebuilds`). */
export const CHAT_PROBLEM_REBUILDS = {
  [CHAT_REFUSED]: (payload: unknown): RebuiltRefusal | undefined => {
    const read = RefusalSchema.safeParse(payload);
    return read.success ? read.data.problem : undefined;
  },
};

/**
 * The refusal to throw for a problem the chat's own work answered with. One with no sentence
 * says its title, as the mount's table says a `session_not_found` with none.
 *
 * @param problem - The problem the hand route sent.
 */
export function chatProblemError(problem: Problem): CapabilityToolError {
  const { status, code, detail, title } = problem;
  const says = detail ?? title;
  const extensions = ExtensionsSchema.safeParse(problem);
  return new CapabilityToolError({
    code: CHAT_REFUSED,
    error: says,
    problem: {
      status,
      code,
      detail: says,
      ...(extensions.success && Object.keys(extensions.data).length > 0
        ? { extensions: extensions.data }
        : {}),
    },
  });
}
