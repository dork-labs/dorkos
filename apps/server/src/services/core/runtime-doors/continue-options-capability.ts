/**
 * The accounts a chat that ran out of usage could continue on, and cancelling
 * the handoff it is waiting for (spec `claude-account-fleet` D9), as the
 * capabilities the mount serves on `GET /api/sessions/{sessionId}/continue-options`
 * and `DELETE /api/sessions/{sessionId}/continue` (DOR-4978).
 *
 * The options' hand route answered only a person: a key and an agent were refused. It
 * declares `audience: 'person'` with no person bar (Security's ruling R2), so
 * the registry asks for a person proof, which a request carrying a key, an
 * agent token or an approval token never has, and refuses the rest
 * `person_only` on every path. No MCP surface.
 *
 * Cancelling asks, in its hand route's order, whether the caller may read the
 * chat (`http.sessionReadGuard`), the chat id, who the caller is, under the name
 * the member directory knows these routes by (`session-continue`), then the
 * person check. The network reached it, so it declares `handler-rules` with no
 * rule of its own (`http/hand-routes/network-reach.baseline.json`).
 *
 * Moving the chat and waiting stay hand routes (`routes/session-continue.ts`):
 * one starts a turn, and both take a body the chat id is checked before.
 *
 * @module services/core/runtime-doors/continue-options-capability
 */
import { z } from 'zod';
import {
  ContinueOptionsResponseSchema,
  LimitPlanResponseSchema,
  type ContinueOptionsResponse,
  type LimitPlan,
} from '@dorkos/shared/schemas';
import type { ProblemCode } from '@dorkos/shared/problem';

import { logger } from '../../../lib/logger.js';
import { parseSessionId } from '../../../lib/route-utils.js';
import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';

/** Why a pending handoff was not cancelled, as the continue service names it. */
export type CancelContinueRefusal =
  'NO_LIMIT' | 'NOT_HANDING_OFF' | 'ALREADY_MOVED' | 'MOVING' | 'FLOW_UNREACHABLE';

/** What both need, wired at boot from the continue service (`session/fleet`). */
export interface ContinueOptionsDeps {
  /** The chat's options, or `no-limit` for a chat that never ran out. Throws on anything else. */
  readonly read: (sessionId: string) => Promise<ContinueOptionsResponse | 'no-limit'>;
  /** The plan once the pending handoff is cancelled, or why it was not. Throws on anything else. */
  readonly cancel: (sessionId: string) => Promise<{ plan: LimitPlan } | CancelContinueRefusal>;
}

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Where a chat that ran out of usage could continue (DOR-4978). */
    continueOptionsDeps?: ContinueOptionsDeps;
  }
}

/** The deps, or a fault: the domain is composed only with them. */
function depsOf(deps: CapabilityDeps): ContinueOptionsDeps {
  if (!deps.continueOptionsDeps) throw new Error('Continue options are unavailable.');
  return deps.continueOptionsDeps;
}

/** The sentences the two refuse with, as the hand routes said them. */
const SAYS = {
  invalidId: 'That chat id isn’t valid.',
  noLimit: 'This chat has not run out of usage, so there is nothing to continue.',
  failed: 'Something went wrong, and nothing was changed.',
} as const;

/** The read's tool codes, each with the hand route's problem code and sentence. */
export const CONTINUE_OPTIONS_TOOL_REFUSALS: Readonly<
  Record<string, { readonly code: ProblemCode; readonly detail: string }>
> = {
  CONTINUE_CHAT_ID_INVALID: { code: 'invalid_request', detail: SAYS.invalidId },
  CONTINUE_NO_LIMIT: { code: 'conflict', detail: SAYS.noLimit },
  CONTINUE_OPTIONS_FAILED: { code: 'internal_error', detail: SAYS.failed },
};

/** `sessions.get_continue_options`: where a chat that ran out of usage could go on. */
const continueOptionsCapability = defineCapability({
  id: 'sessions.get_continue_options',
  title: 'List the accounts a chat that ran out of usage could continue on',
  description:
    'The chat’s current plan, and the accounts to offer in order, each with its usage and a ' +
    'plain-words reason. The account that ran out is left out. `advised` says whether the ' +
    'account advisor’s ranking was used. A person may pick any listed account, including one ' +
    'marked not eligible. Only a person: an agent or a program holding a key is refused.',
  tier: 'observe',
  area: null,
  areaNote: 'a person’s own choice of account for a chat; an agent or a key is refused',
  input: z.object({ sessionId: z.string().describe('The chat that ran out of usage.') }),
  output: ContinueOptionsResponseSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/sessions/{sessionId}/continue-options',
      stability: 'stable',
      audience: 'person',
    },
  },
  httpErrors: {
    400: { description: '`invalid_request`: the chat id is not valid.' },
    409: { description: '`conflict`: the chat has not run out of usage.' },
  },
  invoke: async (deps, input) => {
    const sessionId = parseSessionId(input.sessionId);
    if (!sessionId) {
      throw new CapabilityToolError({ code: 'CONTINUE_CHAT_ID_INVALID', error: SAYS.invalidId });
    }
    let answer: ContinueOptionsResponse | 'no-limit';
    try {
      answer = await depsOf(deps).read(sessionId);
    } catch (err) {
      logger.error('[session-continue] continue-options failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      throw new CapabilityToolError({ code: 'CONTINUE_OPTIONS_FAILED', error: SAYS.failed });
    }
    if (answer === 'no-limit') {
      throw new CapabilityToolError({ code: 'CONTINUE_NO_LIMIT', error: SAYS.noLimit });
    }
    return answer;
  },
});

/** What cancelling refuses, word for word as the hand route and the continue service said it. */
const cancelRefusals = ownRefusals({
  CONTINUE_PERSON_ONLY: {
    status: 403,
    code: 'person_only',
    detail: 'Only a person can move or hold a chat.',
    when: 'the caller is an agent',
  },
  NO_LIMIT: {
    status: 409,
    code: 'conflict',
    detail: SAYS.noLimit,
    when: 'the chat has not run out of usage',
  },
  NOT_HANDING_OFF: {
    status: 409,
    code: 'conflict',
    detail: 'There is no handoff to cancel.',
    when: 'no handoff is pending',
  },
  ALREADY_MOVED: {
    status: 409,
    code: 'conflict',
    detail: 'This work already continued in another chat.',
    when: 'the work already continued in another chat',
  },
  MOVING: {
    status: 409,
    code: 'conflict',
    detail: 'This work is already moving to another account.',
    when: 'the automatic move already started',
  },
  FLOW_UNREACHABLE: {
    status: 503,
    code: 'temporarily_unavailable',
    detail: 'Flow could not be reached, so this was not changed.',
    when: 'the account advisor holds the chat and could not be reached',
  },
});

/** `sessions.cancel_continue`: keep a chat that ran out of usage where it is. */
const cancelContinueCapability = defineCapability({
  id: 'sessions.cancel_continue',
  title: 'Cancel a pending handoff to another account',
  description:
    'An `auto` plan goes back to asking the person. Too late once the automatic move has ' +
    'started. Only a person: an agent is refused.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s own choice of account for a chat; an agent is refused',
  input: z.object({
    sessionId: z.string().uuid().describe('The chat that ran out of usage.'),
  }),
  output: LimitPlanResponseSchema,
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/sessions/{sessionId}/continue',
      stability: 'stable',
      sessionReadGuard: 'sessionId',
      roomCaller: 'after-input',
      roomCallerDoor: 'session-continue',
      inputRefusal: { detail: SAYS.invalidId },
    },
  },
  httpErrors: {
    400: { description: '`invalid_request`: the chat id is not valid.' },
    ...cancelRefusals.httpErrors,
  },
  network: 'handler-rules',
  invoke: async (deps, input, context) => {
    // Absent only off the two HTTP doors, which the registry refuses first; never read as a person.
    if (context.roomCaller?.author.kind !== 'human') {
      throw cancelRefusals.refuse('CONTINUE_PERSON_ONLY');
    }
    let answer: Awaited<ReturnType<ContinueOptionsDeps['cancel']>>;
    try {
      answer = await depsOf(deps).cancel(input.sessionId);
    } catch (err) {
      logger.error('[session-continue] continue (cancel) failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      throw new CapabilityToolError({ code: 'CONTINUE_OPTIONS_FAILED', error: SAYS.failed });
    }
    if (typeof answer === 'string') throw cancelRefusals.refuse(answer);
    return answer;
  },
});

/** Both, on every server, as their hand routes were. */
export const continueOptionsDomain: CapabilityDomain = {
  name: 'sessions',
  assertDeps: depsOf,
  capabilities: [continueOptionsCapability, cancelContinueCapability],
};
