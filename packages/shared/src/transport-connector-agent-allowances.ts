/**
 * The Transport slice for the agents a person lets change issues in a connected app without
 * asking (DOR-5645). Person-only: these are the owner's doors, never an agent's.
 *
 * @module shared/transport-connector-agent-allowances
 */
import type {
  ConnectorAgentAllowanceChange,
  ConnectorAgentAllowancePage,
  ConnectorAgentAllowanceRequest,
  ConnectorAllowanceTeams,
} from './connector-agent-allowance-schemas.js';

/** Which agents change issues in a connected app without asking, and in which teams. */
export interface ConnectorAgentAllowanceTransport {
  /** One page of a connection's live allowances, newest first. */
  listConnectorAgentAllowances(
    connectionId: string,
    cursor?: string
  ): Promise<ConnectorAgentAllowancePage>;
  /**
   * Let one agent change issues in the chosen teams without asking. Waits for "Confirm it's
   * you" before it resolves.
   */
  allowConnectorAgentWrites(
    connectionId: string,
    agentId: string,
    request: ConnectorAgentAllowanceRequest
  ): Promise<ConnectorAgentAllowanceChange>;
  /**
   * One page of the app's teams one agent can see, by name, read through that agent's own Read
   * access; `available` is false when they can't be read.
   */
  listConnectorAllowanceTeams(
    connectionId: string,
    agentId: string,
    cursor?: string
  ): Promise<ConnectorAllowanceTeams>;
  /** Take the yes back: the agent asks again from its next change. Answers at once. */
  stopConnectorAgentAllowance(
    connectionId: string,
    agentId: string
  ): Promise<ConnectorAgentAllowanceChange>;
}
