/**
 * The `person-at-this-computer` caller bar (`http.callerBar: 'person-at-this-computer'`,
 * DOR-4978): a person, at this computer or on an encrypted connection.
 *
 * It is `requirePersonAtThisComputer` (`lib/caller-authority.ts`), the one decision Settings →
 * Backups runs, answered in the surface's own two whole sentences: `403 operator_only` for a caller
 * on another computer over plain `http`, and `403 person_only` for anything that is not a person
 * (an agent, an approval token, a program credential, a signed-in member who does not own this
 * install, or with login on no browser session). The Backups hand route that stays (its Move)
 * calls this same function, so the hand route and the mount cannot drift.
 *
 * It is neither the `this-computer` bar nor the `person` bar: it admits the owner signed in over
 * an encrypted connection and a container-port request that carries a cookie, and it has no
 * origin rung of its own (the `/api` chain in front of every route refuses another site's page).
 *
 * It decides only on the real inbound request it is handed. The capability mount hands it the
 * request's own facts on the REST path and on `/invoke`; no other door can, so below the mount a
 * capability behind this bar is refused (`context/owner-authority.ts`).
 *
 * @module lib/http/person-at-this-computer-bar
 */
import type { PersonAtThisComputerCopy } from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';
import { problemBody } from '@dorkos/http-kit';
import type { RequestFacts } from '../../http/request-facts.js';
import { requirePersonAtThisComputer } from '../caller-authority.js';
import { logger } from '../logger.js';

/**
 * Run the bar on one request.
 *
 * @param facts - The real inbound request's facts (`http/request-facts.ts`).
 * @param copy - The surface's own two sentences.
 * @returns The refusal's problem, or `null` when a person here is asking.
 */
export function assessPersonAtThisComputer(
  facts: RequestFacts,
  copy: PersonAtThisComputerCopy
): Problem | null {
  const refusal = requirePersonAtThisComputer(facts);
  if (refusal === undefined) return null;
  const elsewhere = refusal === 'not-at-this-computer';
  const code = elsewhere ? 'operator_only' : 'person_only';
  logger.debug('[person-at-this-computer-bar] refused', { code });
  return problemBody(code, { detail: elsewhere ? copy.notHere : copy.personOnly });
}
