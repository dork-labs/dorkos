/**
 * The `account-owner` caller bar (`http.callerBar: 'account-owner'`, DOR-4978): the person who
 * owns this install.
 *
 * It is `refuseUnlessAccountOwner` (`lib/caller-authority.ts`), the one decision the onboarding
 * hand routes ran, answered in the capability's own two whole sentences: `403 person_only` for
 * anything that is not a person (an agent, an approval token, an API key, or with login on no
 * browser session) and `403 owner_only` for a person signed in to an account that does not own
 * this install. It is not the `account-decision` bar: it has no origin rung, no program-header
 * rung and no `401`, so with login off a program on this computer that sends no agent header
 * passes, as it passed the hand routes (DOR-505).
 *
 * It decides only on the real inbound request it is handed. The capability mount hands it the
 * request's own facts on the REST path and on `/invoke`; no other door can, so below the mount a
 * capability behind this bar is refused (`context/owner-authority.ts`).
 *
 * @module lib/http/account-owner-bar
 */
import type { AccountOwnerCopy } from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';
import { problemBody } from '@dorkos/http-kit';
import type { RequestFacts } from '../../http/request-facts.js';
import { refuseUnlessAccountOwner } from '../caller-authority.js';
import { logger } from '../logger.js';

/**
 * Run the bar on one request.
 *
 * @param facts - The real inbound request's facts (`http/request-facts.ts`).
 * @param copy - The capability's own two sentences.
 * @returns The refusal's problem, or `null` when the install's owner is asking.
 */
export function assessAccountOwner(facts: RequestFacts, copy: AccountOwnerCopy): Problem | null {
  const refusal = refuseUnlessAccountOwner(facts);
  if (!refusal) return null;
  const code = refusal === 'not-a-person' ? 'person_only' : 'owner_only';
  logger.debug('[account-owner-bar] refused', { code });
  return problemBody(code, {
    detail: refusal === 'not-a-person' ? copy.personOnly : copy.ownerOnly,
  });
}
