import { useQuery } from '@tanstack/react-query';
import type { ConnectorAllowanceTeams } from '@dorkos/shared/connector-agent-allowance-schemas';
import { useTransport } from '@/layers/shared/model';

/** How long a team list stands before it is read again: each read reaches the app. */
const TEAMS_FRESH_MS = 5 * 60_000;

/** The most pages one team list reads; the server caps a list at 250 teams. */
const TEAMS_MAX_PAGES = 5;

/**
 * A team list's key, outside the connection's own: a refresh of the connection or its allowances
 * must not read the app again (each read reaches it, and shows under "Recently").
 */
const teamsKey = (connectionId: string, agentId: string | undefined) =>
  ['allowance-teams', connectionId, agentId] as const;

/**
 * The app's teams one agent can see, every page, by name, read through that agent's own access:
 * what a person picks teams from on the Connections page and on the trusted sources form. Read
 * only when asked for: once an agent is named.
 *
 * @param connectionId - The connected app.
 * @param agentId - The agent, or `undefined` while none is picked.
 */
export function useAllowanceTeams(connectionId: string, agentId: string | undefined) {
  const transport = useTransport();
  return useQuery<ConnectorAllowanceTeams>({
    queryKey: teamsKey(connectionId, agentId),
    enabled: agentId !== undefined,
    staleTime: TEAMS_FRESH_MS,
    queryFn: async () => {
      const first = await transport.listConnectorAllowanceTeams(connectionId, agentId!);
      const teams = [...first.teams];
      let cursor = first.nextCursor;
      for (let page = 1; cursor && page < TEAMS_MAX_PAGES; page += 1) {
        const next = await transport.listConnectorAllowanceTeams(connectionId, agentId!, cursor);
        teams.push(...next.teams);
        cursor = next.nextCursor;
      }
      return { ...first, teams, nextCursor: null };
    },
  });
}
