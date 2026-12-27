/**
 * Who may send to one agent directly, and changing it (spec `send-to-an-agent`
 * §10.1, DOR-5314). The owner reads and replaces the policy whole from the
 * agent's settings; programs and peers never read it.
 *
 * @module entities/mesh/model/use-agent-send-policy
 */
import {
  queryOptions,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { AgentSendPolicy } from '@dorkos/shared/send-policy-schemas';
import type { ProgramView } from '@dorkos/shared/program-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { useTransport } from '@/layers/shared/model';

/**
 * One change to a send policy, as a function of the policy it lands on. It is
 * run again whenever what is under it changes, so it must be pure, and running
 * it on its own result must change nothing.
 */
type AgentSendPolicyChange = (policy: AgentSendPolicy) => AgentSendPolicy;

/**
 * The cached query for one agent's send policy. The cache only ever holds what
 * the server last said; changes still being saved are laid over it on read.
 *
 * @param transport - Where to ask.
 * @param agentId - The agent's mesh id.
 */
function agentSendPolicyQuery(transport: Transport, agentId: string) {
  return queryOptions({
    queryKey: ['mesh', 'send-policy', agentId],
    queryFn: () => transport.getAgentSendPolicy(agentId),
    staleTime: 30_000,
  });
}

/**
 * The mutation key every save for one agent carries, so its pending changes can be found.
 *
 * @param agentId - The agent's mesh id.
 */
function saveKey(agentId: string) {
  return ['mesh', 'send-policy-save', agentId];
}

/**
 * One agent's send policy (the default when nobody set one), with every change
 * still being saved already applied. A save that fails drops out on its own,
 * without touching the changes made after it.
 *
 * @param agentId - The agent's mesh id.
 */
export function useAgentSendPolicy(agentId: string) {
  const transport = useTransport();
  const { data, isError, refetch } = useQuery(agentSendPolicyQuery(transport, agentId));
  const pending = useMutationState({
    filters: { mutationKey: saveKey(agentId), status: 'pending' },
    select: (mutation) => mutation.state.variables as AgentSendPolicyChange,
  });
  const policy = data && pending.reduce((current, change) => change(current), data.policy);
  return { policy, isError, refetch };
}

/**
 * Change one agent's send policy. The server replaces the policy whole, so
 * saves for one agent run one at a time, each built on the server's answer to
 * the one before. Built from the screen instead, two quick changes would each
 * send a policy missing the other.
 *
 * @param agentId - The agent's mesh id.
 */
export function useSetAgentSendPolicy(agentId: string) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  const query = agentSendPolicyQuery(transport, agentId);
  return useMutation({
    mutationKey: saveKey(agentId),
    scope: { id: saveKey(agentId).join(':') },
    mutationFn: async (change: AgentSendPolicyChange) => {
      const { policy } = await queryClient.ensureQueryData(query);
      return transport.setAgentSendPolicy(agentId, change(policy));
    },
    onSuccess: async (view) => {
      // A read that started before this save could land after it with the old policy.
      await queryClient.cancelQueries({ queryKey: query.queryKey });
      queryClient.setQueryData(query.queryKey, view);
    },
    // A failed save may still have reached the server, so ask what it holds.
    // Not awaited: the next save must not wait on it.
    onError: () => void queryClient.invalidateQueries({ queryKey: query.queryKey }),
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
