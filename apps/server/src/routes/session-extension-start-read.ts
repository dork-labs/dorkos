import type { Context } from 'hono';
import { problem } from '@dorkos/http-kit';
import { readCallerPrincipal } from '../lib/caller-principal.js';
import { boundaryRefusal } from '../lib/route-utils.js';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { getRunRecord } from '../services/runs/index.js';
import { openingExtensionStart } from '../services/runs/extension-start/opening.js';
import { sessionNotFound } from './session-route-replies.js';

/** Read a saved start for the person who can watch or stop it while its chat opens. */
export async function sessionOpeningOrMissing(
  c: Context<ApiEnv>,
  sessionId: string
): Promise<Response> {
  if (readCallerPrincipal(honoRequestFacts(c)).kind !== 'operator') return sessionNotFound(c);
  const opening = openingExtensionStart(getRunRecord(), sessionId);
  if (!opening || (await boundaryRefusal(opening.cwd, { allowDorkHome: true })))
    return sessionNotFound(c);
  return problem(c, 'session_start_pending', { extensions: opening.body });
}
