/**
 * The accounts a chat that ran out of usage could continue on (spec
 * `claude-account-fleet` D9), as the capability the mount serves on
 * `GET /api/sessions/{sessionId}/continue-options` (DOR-4978).
 *
 * The hand route answered only a person: a key and an agent were refused. It
 * declares `audience: 'person'` with no person bar (Security's ruling R2), so
 * the registry asks for a person proof, which a request carrying a key, an
 * agent token or an approval token never has, and refuses the rest
 * `person_only` on every path. No MCP surface.
 *
 * Moving the chat, waiting and cancelling stay hand routes
 * (`routes/session-continue.ts`): they act, and one starts a turn.
 *
 * @module services/core/runtime-doors/continue-options-capability
 */
import { z } from 'zod';
import {
  ContinueOptionsResponseSchema,
  type ContinueOptionsResponse,
} from '@dorkos/shared/schemas';
import type { ProblemCode } from '@dorkos/shared/problem';

import { logger } from '../../../lib/logger.js';
import { parseSessionId } from '../../../lib/route-utils.js';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';

/** What the read needs, wired at boot from the continue service (`session/fleet`). */
export interface ContinueOptionsDeps {
  /** The chat's options, or `no-limit` for a chat that never ran out. Throws on anything else. */
  readonly read: (sessionId: string) => Promise<ContinueOptionsResponse | 'no-limit'>;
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

/** Every sentence the read refuses with, as the hand route said it. */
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

/** The read, on every server, as its hand route was. */
export const continueOptionsDomain: CapabilityDomain = {
  name: 'sessions',
  assertDeps: depsOf,
  capabilities: [continueOptionsCapability],
};
