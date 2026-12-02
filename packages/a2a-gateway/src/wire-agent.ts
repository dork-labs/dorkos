/**
 * An agent named on the A2A wire. The wire carries ULIDs only (DOR-5604): the
 * old name a hand-written agent had is a local door's to fold, never the wire's,
 * so an id that is not a ULID finds no agent here.
 *
 * @module a2a-gateway/wire-agent
 */
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';

/**
 * The agent `agentId` names, when it is a ULID.
 *
 * @param registry - Anything that looks an agent up by id.
 * @param agentId - The id the request carried.
 */
export function wireAgent<T>(
  registry: { get(id: string): T | undefined },
  agentId: string
): T | undefined {
  return AGENT_ID_PATTERN.test(agentId) ? registry.get(agentId) : undefined;
}
