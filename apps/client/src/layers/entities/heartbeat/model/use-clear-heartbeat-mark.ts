import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTransport } from '@/layers/shared/model';
import { heartbeatKeys } from './heartbeat-keys';

/**
 * Clear the mark an agent's `HEARTBEAT.md` carries, for the version on screen. The status is
 * re-read after, so a file that changed meanwhile shows its new mark.
 *
 * @param agentId - The agent's Mesh id.
 * @returns The TanStack mutation for `POST /api/agents/:agentId/heartbeat/clear-mark`.
 */
export function useClearHeartbeatMark(agentId: string) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (version: string) => transport.clearHeartbeatMark(agentId, version),
    onSettled: () => queryClient.invalidateQueries({ queryKey: heartbeatKeys.agent(agentId) }),
  });
}
