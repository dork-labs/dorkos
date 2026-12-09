/**
 * The agents a person lets change issues in a connected app without asking, mocked (DOR-5645):
 * none at first, and every change succeeds. The mock remembers each change, so a read after it
 * (a refetch) answers what was set.
 *
 * @module test-utils/mock-connector-agent-allowance-transport
 */
import { vi } from 'vitest';
import type {
  ConnectorAgentAllowance,
  ConnectorAgentAllowanceRequest,
  ConnectorAllowanceTeam,
} from '@dorkos/shared/connector-agent-allowance-schemas';
import type { Transport } from '@dorkos/shared/transport';

/** Two made-up Linear teams every agent can see, unless a test says otherwise. */
export const MOCK_ALLOWANCE_TEAMS: ConnectorAllowanceTeam[] = [
  { id: '0a1b2c3d-0000-4000-8000-00000000000a', name: 'Aurora', key: 'AUR' },
  { id: '0a1b2c3d-0000-4000-8000-00000000000b', name: 'Borealis', key: 'BOR' },
];

/** The time a mocked yes says it was set. */
const SET_AT = '2026-12-08T12:00:00.000Z';

/** One agent's live yes on a Linear account, in one made-up team, unless overridden. */
export function agentAllowance(
  agentId: string,
  overrides: Partial<ConnectorAgentAllowance> = {}
): ConnectorAgentAllowance {
  return {
    agentId,
    displayName: `Agent ${agentId}`,
    scope: 'linear-issues',
    teams: [MOCK_ALLOWANCE_TEAMS[0]!.id],
    createdAt: SET_AT,
    ...overrides,
  };
}

/**
 * Mocks for the three methods, sharing one in-memory store per connection: `list` answers
 * what `allow` and `stop` left there, empty until then.
 */
export function createMockConnectorAgentAllowanceTransport(): Pick<
  Transport,
  | 'listConnectorAgentAllowances'
  | 'allowConnectorAgentWrites'
  | 'stopConnectorAgentAllowance'
  | 'listConnectorAllowanceTeams'
> {
  const stored = new Map<string, Map<string, ConnectorAgentAllowance>>();
  const of = (connectionId: string) => {
    let rows = stored.get(connectionId);
    if (!rows) stored.set(connectionId, (rows = new Map()));
    return rows;
  };
  return {
    listConnectorAgentAllowances: vi.fn().mockImplementation(async (connectionId: string) => ({
      connectionId,
      allowances: [...of(connectionId).values()].reverse(),
      nextCursor: null,
    })),
    allowConnectorAgentWrites: vi
      .fn()
      .mockImplementation(
        async (connectionId: string, agentId: string, request: ConnectorAgentAllowanceRequest) => {
          const rows = of(connectionId);
          const before = rows.get(agentId);
          rows.set(agentId, agentAllowance(agentId, { teams: [...request.teams] }));
          return {
            connectionId,
            agentId,
            scope: request.scope,
            teams: [...request.teams],
            allowed: true,
            changed: before?.teams.join() !== request.teams.join(),
          };
        }
      ),
    listConnectorAllowanceTeams: vi
      .fn()
      .mockImplementation(async (connectionId: string, agentId: string) => ({
        connectionId,
        agentId,
        available: true,
        teams: MOCK_ALLOWANCE_TEAMS,
        nextCursor: null,
      })),
    stopConnectorAgentAllowance: vi
      .fn()
      .mockImplementation(async (connectionId: string, agentId: string) => {
        const changed = of(connectionId).delete(agentId);
        return {
          connectionId,
          agentId,
          scope: 'linear-issues',
          teams: [],
          allowed: false,
          changed,
        };
      }),
  };
}
