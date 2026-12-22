/**
 * The "Outside text" permission (spec `fewer-asks` §7.1), as the Permissions pages read and set
 * it. A slice of the `Transport` (`transport-slices.ts`).
 *
 * @module shared/transport-outside-text
 */
import type {
  AgentOutsideTextChangeResponse,
  AgentOutsideTextResponse,
  OutsideTextChangeResponse,
  OutsideTextResponse,
  SetAgentOutsideTextBody,
  SetOutsideTextBody,
} from './permissions/outside-text-api-schemas.js';

/** Read and set Outside text, for everyone and for one agent. Every write is a person's. */
export interface OutsideTextTransport {
  /** Everyone's stop and the agents set differently (`GET /api/permissions/outside-text`). */
  getOutsideText(): Promise<OutsideTextResponse>;
  /**
   * One agent's stop and where it came from (`GET /api/agents/:agentId/permissions/outside-text`).
   *
   * @param agentId - The agent's id.
   */
  getAgentOutsideText(agentId: string): Promise<AgentOutsideTextResponse>;
  /**
   * Set everyone's stop (`PUT /api/permissions/outside-text`).
   *
   * @param body - The stop and where it was set.
   */
  setOutsideText(body: SetOutsideTextBody): Promise<OutsideTextChangeResponse>;
  /**
   * Set one agent's stop, or `null` to follow what it inherits
   * (`PUT /api/agents/:agentId/permissions/outside-text`).
   *
   * @param agentId - The agent's id.
   * @param body - The stop and where it was set.
   */
  setAgentOutsideText(
    agentId: string,
    body: SetAgentOutsideTextBody
  ): Promise<AgentOutsideTextChangeResponse>;
}
