/**
 * Which agent a computer may say a run acts as (spec `space-computer-contract`
 * §6.2 and §15, step W11, DOR-5290; turns-survive-restarts §3.4.1, #4985).
 *
 * A run from another computer names two agents, both that computer's claim:
 * `agentId`, the agent the turn acts as, and `folderAgentId`, whose home its
 * folder is (labels and grouping only). The home keeps each only when it is a
 * ULID and the agent is **synced to that computer by the home's own record**:
 * the placement names the computer and holds the folders the computer
 * answered this home's put with (`space-computers/placement-sync.ts`).
 * Otherwise it reads none. What a computer reports it holds (its status's
 * `facts`) never grants a claim, and a remove takes effect the moment the
 * home forgets the folders, before it is sent.
 *
 * W14 reads it when a run's started fact arrives from a computer.
 *
 * @module services/core/hub-relay/agent-sync/synced-agents
 */
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';

/** The home's own record of where an agent is placed and what its computer answered. */
export interface SyncedRecord {
  /** The agent's placement, or `null` when it runs on the home. */
  placement(agentId: string): { hostId: string; homePath: string | null } | null;
}

/** The agents a run from a computer names, as that computer claims them. */
export interface RunAgentClaim {
  /** The agent the turn acts as. */
  agentId?: string | null;
  /** Whose home the run's folder is: labels and grouping only. */
  folderAgentId?: string | null;
}

/** What the home keeps of a claim: each agent, or `null` when it reads none. */
export interface KeptRunAgents {
  agentId: string | null;
  folderAgentId: string | null;
}

/** The claims a home keeps from its computers. */
export class SyncedAgents {
  /**
   * Read the home's own record of its placements.
   *
   * @param record - The placements and what each computer answered.
   */
  constructor(private readonly record: SyncedRecord) {}

  /**
   * Whether an agent is synced to a computer by this home's own record.
   *
   * @param hostId - The computer's record id.
   * @param agentId - The agent.
   */
  syncedTo(hostId: string, agentId: string): boolean {
    if (!AGENT_ID_PATTERN.test(agentId)) return false;
    const placed = this.record.placement(agentId);
    return placed !== null && placed.hostId === hostId && placed.homePath !== null;
  }

  /**
   * Keep each agent a computer's run names only when it is synced to that
   * computer; read none otherwise.
   *
   * @param hostId - The computer the run came from, by the home's record.
   * @param claim - The agents the run names.
   */
  claim(hostId: string, claim: RunAgentClaim): KeptRunAgents {
    const kept = (agentId: string | null | undefined) =>
      typeof agentId === 'string' && this.syncedTo(hostId, agentId) ? agentId : null;
    return { agentId: kept(claim.agentId), folderAgentId: kept(claim.folderAgentId) };
  }
}
