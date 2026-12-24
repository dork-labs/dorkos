/**
 * The `local-browser` caller bar (`http.callerBar: 'local-browser'`, DOR-4978): the Agent
 * browser's human controls, in the decision their hand routes run (`routes/local-browser.ts`).
 *
 * It is its own decision, never the `this-computer` bar (`assessThisComputer`) or the front door
 * (Security, mount gaps condition 1): at this computer by `isAtThisComputer`, then
 * `clearsTheAgentBar` and, where a session is asked for, this computer's owner
 * (`computerOwner().is`); then, for the controls that take a person, `personHereRefusal` and this
 * computer's owner again. The hand routes and the capability mount call these same functions, so
 * every caller hears the same status, code and sentence on both.
 *
 * It decides only on the real inbound request it is handed. The capability mount hands it the
 * request's own facts on the REST path and on `/invoke`; no other door can, so below the mount a
 * capability behind this bar is refused (`context/owner-authority.ts`).
 *
 * @module lib/http/local-browser-bar
 */
import {
  LOCAL_BROWSER_BAR_SENTENCES,
  type LocalBrowserPersonOnly,
} from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';
import { problemBody } from '@dorkos/http-kit';
import type { RequestFacts } from '../../http/request-facts.js';
import { clearsTheAgentBar, personHereRefusal } from '../caller-authority.js';
import { computerOwner } from '../../services/core/computer-owner/computer-owner.js';
import { isAtThisComputer, personSessionRequired } from '../../services/core/auth/gate-policy.js';

/**
 * The bar every Agent browser control runs first: a caller at this computer (`operator_only`),
 * then the agent bar and, where a session is asked for, this computer's owner (`owner_only`).
 *
 * @param facts - The real inbound request's facts.
 * @returns The refusal's problem, or `undefined` when the caller may go on.
 */
export function refuseLocalBrowserCaller(facts: RequestFacts): Problem | undefined {
  if (!isAtThisComputer(facts)) {
    return problemBody('operator_only', { detail: LOCAL_BROWSER_BAR_SENTENCES.elsewhere });
  }
  if (
    !clearsTheAgentBar(facts) ||
    (personSessionRequired(facts) && !computerOwner().is(facts.user))
  )
    return problemBody('owner_only', { detail: LOCAL_BROWSER_BAR_SENTENCES.notOwner });
  return undefined;
}

/**
 * Whether the caller is the person here: no agent, API key or approval token, and, when signed
 * in, this computer's owner.
 *
 * @param facts - The request's facts.
 */
export function isLocalBrowserPerson(facts: RequestFacts): boolean {
  if (personHereRefusal(facts) !== undefined) return false;
  return !facts.user || computerOwner().is(facts.user);
}

/**
 * The person check the controls that take a person add after {@link refuseLocalBrowserCaller}.
 *
 * @param facts - The real inbound request's facts.
 * @param sentence - The control's own `person_only` sentence.
 * @returns The refusal's problem, or `undefined` when the person here is asking.
 */
export function refuseLocalBrowserNonPerson(
  facts: RequestFacts,
  sentence: LocalBrowserPersonOnly
): Problem | undefined {
  return isLocalBrowserPerson(facts) ? undefined : problemBody('person_only', { detail: sentence });
}

/**
 * Run the bar on one request, as the capability mount does.
 *
 * @param facts - The real inbound request's facts (`http/request-facts.ts`).
 * @param personOnly - The surface's person sentence, when its control takes a person.
 * @returns The refusal's problem, or `null` when the caller may go on.
 */
export function assessLocalBrowser(
  facts: RequestFacts,
  personOnly: LocalBrowserPersonOnly | undefined
): Problem | null {
  const refused =
    refuseLocalBrowserCaller(facts) ??
    (personOnly === undefined ? undefined : refuseLocalBrowserNonPerson(facts, personOnly));
  return refused ?? null;
}
