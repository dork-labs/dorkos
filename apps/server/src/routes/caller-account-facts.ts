/**
 * What the HTTP dispatcher hands a capability call about the caller's account:
 * the person the session gate proved, whose seats bound its chat reads, and
 * what a program's key may change
 * (spec `send-to-an-agent` §8.7, DOR-5325).
 *
 * @module routes/caller-account-facts
 */
import { sessionAccountFacts } from '../services/core/member-checks/member-directory.js';
import { isAtThisComputer } from '../services/core/auth/gate-policy.js';
import { invokeKeyWritesOf, type KeyWrites } from '../lib/program-reach/key-writes.js';
import { seatScopeOf, type SeatScope } from '../lib/program-reach/program-reach.js';
import type { RequestFacts } from '../http/request-facts.js';

/**
 * The account facts, seat scope and key rule a capability call carries from this request.
 *
 * @param facts - The request's facts.
 * @param rest - Whether it came through the capability's own REST path, which keeps its own
 *   bars: a key's level rule is `/invoke`'s.
 */
export async function callerAccountFacts(
  facts: RequestFacts,
  rest?: boolean
): Promise<{
  readonly userId?: string;
  readonly seatScope?: SeatScope;
  readonly keyWrites?: KeyWrites;
}> {
  const seatScope = seatScopeOf(facts);
  const caller = { identity: facts.agentIdentity, user: facts.user };
  const keyWrites = rest
    ? undefined
    : await invokeKeyWritesOf(caller, () => isAtThisComputer(facts));
  return {
    ...sessionAccountFacts(facts.user),
    ...(seatScope ? { seatScope } : {}),
    ...(keyWrites ? { keyWrites } : {}),
  };
}
