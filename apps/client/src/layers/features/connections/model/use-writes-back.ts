import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ConnectorWritesBackChangeRequest,
  ConnectorWritesBackRead,
} from '@dorkos/shared/connector-exclusion-schemas';
import { connectorKeys } from '@/layers/entities/connectors';
import { useTransport } from '@/layers/shared/model';

/** The switches' cache key, under the connection so a refresh of it refreshes this too. */
const writesBackKey = (connectionId: string) =>
  [...connectorKeys.connection(connectionId), 'writes-back'] as const;

/**
 * What agents may write to this connected app without asking: whether one that
 * only read it may write back (DOR-4794), and whether agents the owner made
 * may change its issues and comments. Each is off until the owner turns it on.
 *
 * @param connectionId - The connected app.
 */
export function useWritesBack(connectionId: string) {
  const transport = useTransport();
  return useQuery<ConnectorWritesBackRead>({
    queryKey: writesBackKey(connectionId),
    queryFn: () => transport.getConnectorWritesBack(connectionId),
  });
}

/**
 * Turn the switch on or off. Turning it on resolves only after "Confirm it's
 * you"; turning it off answers at once.
 *
 * @param connectionId - The connected app.
 */
export function useSetWritesBack(connectionId: string) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: ConnectorWritesBackChangeRequest) =>
      transport.setConnectorWritesBack(connectionId, change),
    onSuccess: ({ changed: _changed, ...done }) =>
      queryClient.setQueryData<ConnectorWritesBackRead>(writesBackKey(connectionId), (before) => ({
        ...before,
        ...done,
      })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: writesBackKey(connectionId) }),
  });
}

/**
 * Let agents the owner made change issues and comments in this app without
 * asking, or stop it. On resolves only after "Confirm it's you"; off answers
 * at once. Either way the accounts are read again: one that was offered under
 * Needs you no longer is.
 *
 * @param connectionId - The connected app.
 */
export function useSetTeamWrites(connectionId: string) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => transport.setConnectorTeamWrites(connectionId, on),
    onSuccess: ({ changed: _changed, ...done }) =>
      queryClient.setQueryData<ConnectorWritesBackRead>(
        writesBackKey(connectionId),
        (before) =>
          before?.teamWrites && { ...before, teamWrites: { ...before.teamWrites, ...done } }
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: connectorKeys.connections() }),
  });
}

/**
 * Answer the waiting team-writes offer with "Not now", for good. It turns
 * nothing on or off.
 *
 * @param connectionId - The connected app.
 */
export function useDismissTeamWritesOffer(connectionId: string) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => transport.dismissConnectorTeamWritesOffer(connectionId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: connectorKeys.connections() }),
  });
}
