import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTransport } from '@/layers/shared/model';
import type { ConnectorReadMatch } from '@dorkos/shared/types';
import { TASKS_KEY } from './use-tasks';

/** Root of every schedule's connector reads query. Its own root, never under `['tasks']`. */
const CONNECTOR_READS_ROOT = 'task-connector-reads';

/**
 * What each of a schedule's connector read requests matches for the owner now (DOR-4832). Keyed
 * on the requests too, so a file that adds or drops one is read again.
 *
 * @param taskId - The schedule.
 * @param requests - What its file asks for; no query when it asks for none.
 */
export function useTaskConnectorReads(taskId: string, requests: readonly string[]) {
  const transport = useTransport();
  return useQuery({
    queryKey: [CONNECTOR_READS_ROOT, taskId, requests.join(',')] as const,
    queryFn: () => transport.getTaskConnectorReads(taskId),
    enabled: requests.length > 0,
  });
}

/**
 * Approve the connector read matches a person saw. A person's action; the server refuses any
 * agent, and one that changed since. The calling button shows its own failure.
 */
export function useApproveTaskConnectorReads() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, reads }: { taskId: string; reads: ConnectorReadMatch[] }) =>
      transport.approveTaskConnectorReads(taskId, reads),
    onSettled: (_answer, _error, { taskId }) => {
      queryClient.invalidateQueries({ queryKey: [CONNECTOR_READS_ROOT, taskId] });
      queryClient.invalidateQueries({ queryKey: [...TASKS_KEY], exact: true });
    },
    meta: { errorLabel: 'Couldn’t approve the reads', isShownInline: () => true },
  });
}
