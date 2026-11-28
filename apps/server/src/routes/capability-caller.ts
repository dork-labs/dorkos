/**
 * The HTTP dispatcher's caller: the one builder of `context.caller`
 * (`services/core/capabilities/context/caller.ts`, spec `send-to-an-agent`
 * §6.2), wired to this server's own answers about the person, the owner and
 * the agents.
 *
 * @module routes/capability-caller
 */
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import type { RequestFacts } from '../http/request-facts.js';
import { readOwnerAccount } from '../services/core/auth/index.js';
import { personSessionRequired } from '../services/core/auth/gate-policy.js';
import { buildCaller, type CallerPass } from '../services/core/capabilities/context/caller.js';
import { resolveAgentIdForPath } from '../services/mesh/agent-path-lookup.js';

/**
 * The person rule (`isPersonTurn`, `lib/caller-authority.ts`), asked without
 * refusing anything: no agent identity, and the person's session wherever one
 * can be asked for. `isPersonTurn` also notes a request it would refuse for
 * want of that session, which turns a write's refusal into the app's password
 * step-up; naming the caller of every call must not do that.
 *
 * @param facts - The request's facts.
 */
function isPerson(facts: RequestFacts): boolean {
  if (presentsAgentIdentity(facts)) return false;
  return facts.user?.credential === 'cookie' || !personSessionRequired(facts);
}

/**
 * Who is calling, as the capability's handler will see it.
 *
 * @param facts - The request's facts: the asking request's, or the confirming
 *   one's when a held call commits.
 * @returns The minted caller, or `undefined` when there is none to name.
 */
export function callerOfRequest(facts: RequestFacts): CallerPass | undefined {
  return buildCaller(facts, {
    isPerson,
    ownerAccountId: () => readOwnerAccount()?.id ?? null,
    agentIdAt: resolveAgentIdForPath,
  });
}
