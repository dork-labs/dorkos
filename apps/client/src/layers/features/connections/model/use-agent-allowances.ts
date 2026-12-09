import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ConnectorAgentAllowancePage,
  ConnectorAgentAllowanceRequest,
  ConnectorAllowanceTeams,
} from '@dorkos/shared/connector-agent-allowance-schemas';
import { connectorKeys } from '@/layers/entities/connectors';
import { useTransport } from '@/layers/shared/model';

/** The list's cache key, under the connection so a refresh of it refreshes this too. */
const allowancesKey = (connectionId: string) =>
  [...connectorKeys.connection(connectionId), 'agent-allowances'] as const;

/**
 * The agents the person lets change issues in this connected app without asking, and in
 * which teams (DOR-5645). The first page, newest first: a connection has a handful at most.
 *
 * @param connectionId - The connected app.
 */
export function useAgentAllowances(connectionId: string) {
  const transport = useTransport();
  return useQuery<ConnectorAgentAllowancePage>({
    queryKey: allowancesKey(connectionId),
    queryFn: () => transport.listConnectorAgentAllowances(connectionId),
  });
}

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
 * The app's teams one agent can see, every page, by name: what the person picks from, and how a
 * row names the teams it covers. Read only when asked for: once an agent is named.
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

/**
 * Let one agent change issues in the chosen teams without asking. Resolves only after
 * "Confirm it's you".
 *
 * @param connectionId - The connected app.
 */
export function useAllowAgentWrites(connectionId: string) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      agentId,
      request,
    }: {
      agentId: string;
      request: ConnectorAgentAllowanceRequest;
    }) => transport.allowConnectorAgentWrites(connectionId, agentId, request),
    onSettled: () => queryClient.invalidateQueries({ queryKey: allowancesKey(connectionId) }),
  });
}

/**
 * Take one agent's yes back: it asks again from its next change. Answers at once, and the row
 * leaves the list straight away.
 *
 * @param connectionId - The connected app.
 */
export function useStopAgentAllowance(connectionId: string) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (agentId: string) => transport.stopConnectorAgentAllowance(connectionId, agentId),
    onSuccess: (done) =>
      queryClient.setQueryData<ConnectorAgentAllowancePage>(allowancesKey(connectionId), (page) =>
        page
          ? { ...page, allowances: page.allowances.filter((row) => row.agentId !== done.agentId) }
          : page
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: allowancesKey(connectionId) }),
  });
}
