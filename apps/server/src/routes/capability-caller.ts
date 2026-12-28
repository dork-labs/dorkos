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
import { personSessionRequired } from '../services/core/auth/gate-policy.js';
import {
  buildCaller,
  buildMcpCaller,
  type CallerFacts,
  type CallerOptions,
  type CallerPass,
  type McpCallerFacts,
} from '../services/core/capabilities/context/caller.js';
import { resolveAgentIdForPath } from '../services/mesh/agent-path-lookup.js';

/**
 * The person rule (`isPersonTurn`, `lib/caller-authority.ts`), asked without
 * refusing anything: no agent identity, and the person's session wherever one
 * can be asked for. `isPersonTurn` also notes a request it would refuse for
 * want of that session, which turns a write's refusal into the app's password
 * step-up; naming the caller of every call must not do that. The document
 * channel names its hand routes' callers with it too (`DocChannelHttp.actor`).
 *
 * @param facts - The request's facts.
 */
export function isPersonCaller(facts: RequestFacts): boolean {
  if (presentsAgentIdentity(facts)) return false;
  return facts.user?.credential === 'cookie' || !personSessionRequired(facts);
}

/**
 * The install owner's account id, read by the reader the composition already
 * holds and hands in ({@link setCallerOwnerReader}); none until it does.
 */
let ownerAccountIdOf: () => string | null = () => null;

/**
 * Hand in the owner's account id reader. Boot passes the one it builds for
 * the desktop sign-in (`startup/steps/core-stores.ts`), so naming a person
 * caller adds no owner read of its own.
 *
 * @param read - Answers the owner's account id, or `null` before one exists.
 */
export function setCallerOwnerReader(read: () => string | null): void {
  ownerAccountIdOf = read;
}

/**
 * The owner's account id, by the reader boot handed in: for another part of
 * the composition that names the owner (the programs, DOR-5313), so it adds no
 * owner read of its own.
 */
export function callerOwnerAccountId(): string | null {
  return ownerAccountIdOf();
}

/**
 * Who is calling, as the capability's handler will see it.
 *
 * @param facts - The request's facts: the asking request's, or the confirming
 *   one's when a held call commits. The A2A routes add the peer credential their
 *   check accepted (`honoMcpAuth`'s `mcpPeer`); `/api` never has one.
 * @param options - What the capability being called declares about its caller.
 * @returns The minted caller, or `undefined` when there is none to name.
 */
export function callerOfRequest(
  facts: RequestFacts & Pick<CallerFacts, 'peer'>,
  options: CallerOptions = {}
): CallerPass | undefined {
  return buildCaller(
    facts,
    {
      isPerson: isPersonCaller,
      ownerAccountId: () => ownerAccountIdOf(),
      agentIdAt: resolveAgentIdForPath,
    },
    options
  );
}

/**
 * Who is calling the outside `/mcp` server, as its tools' handlers will see
 * it: from the `/mcp` gate's decision (`routes/mcp.ts`), by the same order.
 *
 * @param facts - What the `/mcp` gate decided about the call.
 * @returns The minted caller, or `undefined` when there is none to name.
 */
export function callerOfMcpRequest(facts: McpCallerFacts): CallerPass | undefined {
  return buildMcpCaller(facts, { agentIdAt: resolveAgentIdForPath });
}
