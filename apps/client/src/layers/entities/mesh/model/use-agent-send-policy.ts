/**
 * Who may send to one agent directly, and changing it (spec `send-to-an-agent`
 * §10.1, DOR-5314). The owner reads and replaces the policy whole from the
 * agent's settings; programs and peers never read it.
 *
 * @module entities/mesh/model/use-agent-send-policy
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AgentSendPolicy } from '@dorkos/shared/send-policy-schemas';
import type { ProgramView } from '@dorkos/shared/program-schemas';
import { useTransport } from '@/layers/shared/model';

/**
 * The query key for one agent's send policy.
 *
 * @param agentId - The agent's mesh id.
 */
export function agentSendPolicyKey(agentId: string) {
  return ['mesh', 'send-policy', agentId] as const;
}

/**
 * One agent's send policy, or the default when nobody set one.
 *
 * @param agentId - The agent's mesh id, or `null` to ask nothing.
 */
export function useAgentSendPolicy(agentId: string | null) {
  const transport = useTransport();
  return useQuery({
    queryKey: agentSendPolicyKey(agentId ?? ''),
    queryFn: () => transport.getAgentSendPolicy(agentId as string),
    enabled: agentId !== null,
    staleTime: 30_000,
  });
}

/**
 * Replace one agent's send policy whole.
 *
 * @param agentId - The agent's mesh id.
 */
export function useSetAgentSendPolicy(agentId: string) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (policy: AgentSendPolicy) => transport.setAgentSendPolicy(agentId, policy),
    onSuccess: (view) => queryClient.setQueryData(agentSendPolicyKey(agentId), view),
    meta: { errorLabel: 'Couldn’t save who can message this agent' },
  });
}

/**
 * The owner's programs to pick from, the first page of up to 200: enough for a
 * list a person reads through. Only asked while the picker is open.
 *
 * @param enabled - Whether the picker needs the list now.
 */
export function useSendPolicyPrograms(enabled: boolean) {
  const transport = useTransport();
  return useQuery<ProgramView[]>({
    queryKey: ['programs', 'send-policy-picker'],
    queryFn: async () => (await transport.listPrograms({ limit: 200 })).programs,
    enabled,
    staleTime: 30_000,
  });
}
