/**
 * What the app's sign-in landing page reads (`/signed-in?landing=<id>`), as capabilities the mount
 * serves on the paths the page always used (ADR 261123-170830, DOR-4978): the record a sign-in
 * callback left (`sign-in-landings.ts`), and Try again, which starts the same sign-in once more.
 *
 * **Only at this computer** (`http.callerBar: 'place'`), like the callbacks that write the records:
 * the browser that signed in is the person's own, on this machine. The bar asks nothing about who
 * is calling, as the hand routes asked nothing. Neither call echoes anything a caller sent; a
 * record's words were written by the server, and a failed restart answers with a fixed sentence
 * while the cause goes to the log.
 *
 * @module services/core/sign-in-landing/sign-in-landing-capabilities
 */
import { z } from 'zod';
import { SignInLandingSchema, SignInRetryResultSchema } from '@dorkos/shared/sign-in-landing';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import type { CapabilityHttpError } from '../capabilities/declarations/refusal-sentences.js';
import { signInLandings, type SignInLandingStore } from './sign-in-landings.js';

/** What a record that expired, or was never written, answers. */
const EXPIRED = 'This sign-in page expired.';

/** Why these sit in no permission area, for the catalog. */
const AREA_NOTE = 'the page a sign-in to a service ends on, for the browser that made it';

/** The place bar in the hand routes' own sentence. */
const HERE = {
  callerBar: 'place',
  placeSentence: 'Open this on the computer DorkOS runs on.',
} as const;

/** The record's id, for both calls. */
const LandingInputSchema = z.object({
  id: z.string().describe('The record’s id, from `/signed-in?landing=<id>`.'),
});

/** The `404` for a record that is gone: `expired`, which every other route answers `410`. */
const GONE_ERROR: Record<404, CapabilityHttpError> = {
  404: {
    description: `The record expired or never existed (\`expired\`, answered as \`404\`): “${EXPIRED}”`,
    rebuilds: {
      SIGN_IN_LANDING_EXPIRED: () => ({ status: 404, code: 'expired', detail: EXPIRED }),
    },
  },
};

/** The refusal {@link GONE_ERROR} answers. */
function gone(): CapabilityToolError {
  return new CapabilityToolError({ code: 'SIGN_IN_LANDING_EXPIRED', error: EXPIRED });
}

const retryRefusals = ownRefusals({
  SIGN_IN_NO_RETRY: {
    status: 409,
    code: 'signin_no_retry',
    detail: 'This sign-in can’t start again here.',
    when: 'the sign-in finished, or it can’t be started again',
  },
  SIGN_IN_RETRY_FAILED: {
    status: 502,
    code: 'upstream_unavailable',
    detail: 'Couldn’t start the sign-in again.',
    when: 'the service could not start the sign-in',
  },
});

/**
 * The landing page's domain.
 *
 * @param landings - The landing store; the server's own unless a test passes one.
 */
export function createSignInLandingDomain(
  landings: SignInLandingStore = signInLandings
): CapabilityDomain {
  return {
    name: 'sign-in-landings',
    capabilities: [
      defineCapability({
        id: 'sign-in-landings.get',
        title: 'Read how a sign-in to a service ended',
        description:
          'The record a sign-in to an MCP server or OpenRouter left when it finished: which ' +
          'service, whether it connected, and where to go back to. The record lives a short ' +
          'while. Only at the computer DorkOS runs on.',
        tier: 'observe',
        area: null,
        areaNote: AREA_NOTE,
        input: LandingInputSchema,
        output: SignInLandingSchema.openapi('SignInLanding'),
        surfaces: {
          http: { method: 'get', path: '/api/sign-in-landings/{id}', noStore: true, ...HERE },
        },
        httpErrors: GONE_ERROR,
        invoke: async (_deps, { id }) => {
          const landing = landings.get(id);
          if (!landing) throw gone();
          return landing;
        },
      }),
      defineCapability({
        id: 'sign-in-landings.retry',
        title: 'Start a sign-in to a service again',
        description:
          'Starts the same sign-in once more from its landing page. Answers the new sign-in link ' +
          'to open, or `connected` when it is already signed in. Only at the computer DorkOS ' +
          'runs on.',
        tier: 'act',
        area: null,
        areaNote: AREA_NOTE,
        input: LandingInputSchema,
        output: SignInRetryResultSchema.openapi('SignInRetryResult'),
        surfaces: {
          http: { method: 'post', path: '/api/sign-in-landings/{id}/retries', ...HERE },
        },
        httpErrors: { ...GONE_ERROR, ...retryRefusals.httpErrors },
        invoke: async (deps, { id }) => {
          if (!landings.get(id)) throw gone();
          const restarted = landings.retry(id);
          if (!restarted) throw retryRefusals.refuse('SIGN_IN_NO_RETRY');
          try {
            return await restarted;
          } catch (err) {
            // Logged as the hand route logged it; the answer is the fixed sentence.
            deps.logger.warn('[sign-in-landings] Try again could not start the sign-in', {
              reason: err instanceof Error ? err.message : String(err),
            });
            throw retryRefusals.refuse('SIGN_IN_RETRY_FAILED');
          }
        },
      }),
    ],
  };
}
