import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ConnectorAgentAllowancePage,
  ConnectorAgentAllowanceRequest,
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
