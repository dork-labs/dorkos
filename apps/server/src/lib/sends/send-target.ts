/**
 * The one resolver for "which agent does this name?" (spec `send-to-an-agent`
 * §5.1, DOR-5316): an agent id, a `dork:agent:` reference, or an address,
 * answered as one agent id or "not found".
 *
 * It reads the space's record of agents (the registry's record for an id, which
 * the caller passes in), never a folder on this computer (invariant A4): an
 * agent that runs on another computer is found by its record, and the space
 * face picks the computer when a run is handed over.
 *
 * "Not allowed" answers exactly as "not found" (§5.3): a caller the `admits`
 * check refuses learns nothing about whether the agent exists.
 *
 * Shared by every door: `chat.send`'s agent branch calls it, and `agent.send`
 * will. It lives in `lib/`, pure, so each server domain reaches the same code
 * without importing another domain.
 *
 * @module lib/sends/send-target
 */
import { DORK_ID_PATTERN, DORK_SCHEME, parseAnyDorkReference } from '@dorkos/shared/dork-ref';
import { parseEntityRef } from '@dorkos/shared/entity-ref';

/** The detail a missing agent and a refused one both get, word for word (§5.3). */
export const NO_AGENT_TO_SEND_TO = 'No agent you can send to has that name.';

/** The detail for a reference of another kind, such as a chat or a room (§5.1). */
export const SEND_TO_AN_AGENT = 'Send to an agent, not a chat or a room.';

/**
 * The detail for an address until this install's space has a slug of its own
 * (item 2). Addresses parse; they cannot be matched to this space yet.
 */
export const ADDRESSES_NOT_YET = 'Sending to an address is not supported yet. Use the agent’s id.';

/** What the resolver reads: the space's record of agents, by id. */
export interface SendTargetDeps {
  /** The registry's record for an agent id, or undefined when there is none. */
  agentRecord(agentId: string): unknown;
}

/** What one resolution answers. */
export type SendTargetResolution =
  /** One agent, and the conversation an address named, when it named one. */
  | { readonly ok: true; readonly agentId: string; readonly conversationName?: string }
  /** No agent the caller may send to has that name: missing, refused, or not a name at all. */
  | { readonly ok: false; readonly reason: 'not-found' }
  /** A well-formed reference of another kind (`dork:chat:`, `dork:room:` and so on). */
  | { readonly ok: false; readonly reason: 'not-an-agent'; readonly kind: string }
  /** A well-formed address; matching one waits for item 2's space slug. */
  | { readonly ok: false; readonly reason: 'address-unsupported' };

/** Whether the caller may send to an agent. Absent means every agent is open to it. */
export type SendTargetAdmits = (agentId: string) => boolean | Promise<boolean>;

const NOT_FOUND = { ok: false, reason: 'not-found' } as const;

/**
 * Resolve what a caller named to one agent.
 *
 * A bare string is an agent id, matched exactly against the registry; the
 * registry is the authority, so no id pattern beyond the reference grammar's is
 * checked here. A string that starts with `dork:` must be a reference or an
 * address; anything else under that scheme is "not found".
 *
 * @param deps - The space's record of agents.
 * @param to - An agent id, a `dork:agent:<id>` reference, or a `dork:<space>/<handle>[/<name>]` address.
 * @param admits - The caller's send policy check; a refusal answers as "not found".
 * @returns The agent id, or why there is none.
 */
export async function resolveSendTarget(
  deps: SendTargetDeps,
  to: string,
  admits?: SendTargetAdmits
): Promise<SendTargetResolution> {
  const named = nameOf(to);
  if (!named.ok) return named;
  if (deps.agentRecord(named.agentId) === undefined) return NOT_FOUND;
  if (admits && !(await admits(named.agentId))) return NOT_FOUND;
  return named;
}

/** The agent id a string names, before the registry or the policy is asked. */
function nameOf(to: string): SendTargetResolution {
  if (!to.startsWith(DORK_SCHEME)) {
    return DORK_ID_PATTERN.test(to) ? { ok: true, agentId: to } : NOT_FOUND;
  }
  const ref = parseAnyDorkReference(to);
  if (ref.ok) {
    return ref.value.kind === 'agent'
      ? { ok: true, agentId: ref.value.id }
      : { ok: false, reason: 'not-an-agent', kind: ref.value.kind };
  }
  // An address needs this install's own space slug to match its space part (§5.1).
  // Until item 2 brings one, a well-formed address gets its own answer instead of
  // a "not found" that would read as "no such agent".
  const entity = parseEntityRef(to);
  if (!entity.ok && entity.reason === 'is-address') {
    return { ok: false, reason: 'address-unsupported' };
  }
  return NOT_FOUND;
}
