/**
 * What the HTTP dispatcher hands a capability call about the caller's account:
 * the person the session gate proved, and whose seats bound its chat reads
 * (spec `send-to-an-agent` §8.7, DOR-5325).
 *
 * @module routes/caller-account-facts
 */
import { sessionAccountFacts } from '../services/core/member-checks/member-directory.js';
import { seatScopeOf, type SeatScope } from '../lib/program-reach/program-reach.js';
import type { RequestFacts } from '../http/request-facts.js';

/**
 * The account facts and seat scope a capability call carries from this request.
 *
 * @param facts - The request's facts.
 */
export function callerAccountFacts(
  facts: Pick<RequestFacts, 'headers' | 'user' | 'agentIdentity'>
): { readonly userId?: string; readonly seatScope?: SeatScope } {
  const seatScope = seatScopeOf(facts);
  return { ...sessionAccountFacts(facts.user), ...(seatScope ? { seatScope } : {}) };
}
