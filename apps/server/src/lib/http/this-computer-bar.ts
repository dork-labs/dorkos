/**
 * The `this-computer` caller bar (`http.callerBar: 'this-computer'`, DOR-4978): a person, at the
 * computer running DorkOS.
 *
 * It is the person bar (`assessPerson`, with the surface's own copy), then the place:
 * `classifyRequest(facts, currentServerRole()).kind === 'this-computer'`, in that order, as the
 * load gate's and the shell check's hand routes ran them. The LAN, a tunnel, managed remote access,
 * the relay, a forwarding header, a non-loopback peer, `Host`, `Origin` or `Referer`, a hub and an
 * agent computer are refused `operator_only` with one fixed sentence.
 *
 * Strict on purpose: it never uses `isAtThisComputer` (`services/core/auth/gate-policy.ts`), which
 * also admits a container-port request that carries a cookie. "A phone gets the notice and not the
 * switch."
 *
 * It classifies only the real inbound request it is handed. The capability mount hands it the
 * request's own facts on the REST path and on `/invoke`; no other door can, so below the mount a
 * capability behind this bar is refused (`context/owner-authority.ts`).
 *
 * @module lib/http/this-computer-bar
 */
import { THIS_COMPUTER_ONLY } from '@dorkos/shared/capabilities';
import { problemBody } from '@dorkos/http-kit';
import type { RequestFacts } from '../../http/request-facts.js';
import { classifyRequest } from '../request-classifier.js';
import { currentServerRole } from '../server-role.js';
import { logger } from '../logger.js';
import { assessPerson, type PersonBarCopy, type PersonRefusal } from './person-bar.js';

/**
 * Run the bar on one request.
 *
 * @param facts - The real inbound request's facts (`http/request-facts.ts`).
 * @param copy - What the surface's person refusals say.
 * @returns The refusal, or `null` when a person at this computer is asking.
 */
export function assessThisComputer(facts: RequestFacts, copy: PersonBarCopy): PersonRefusal | null {
  const refused = assessPerson(facts, copy);
  if (refused) return refused;
  if (classifyRequest(facts, currentServerRole()).kind === 'this-computer') return null;
  logger.debug('[this-computer-bar] refused', { code: 'operator_only' });
  const body = problemBody('operator_only', { detail: THIS_COMPUTER_ONLY });
  return { status: body.status, body };
}
