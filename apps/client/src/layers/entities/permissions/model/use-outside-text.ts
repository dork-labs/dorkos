import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { OutsideTextStop, PermissionSurface } from '@dorkos/shared/permissions';
import { useTransport } from '@/layers/shared/model';
import { permissionKeys } from './permission-keys';
import type { PermissionScope } from './use-set-permission';

/**
 * Everyone's Outside text stop and the agents set differently (spec `fewer-asks` §7.1).
 *
 * @returns The TanStack Query result for `GET /api/permissions/outside-text`.
 */
export function useOutsideText() {
  const transport = useTransport();
  return useQuery({
    queryKey: permissionKeys.outsideText(),
    queryFn: () => transport.getOutsideText(),
  });
}

/**
 * One agent's Outside text stop, what it inherits, and whether the owner made it.
 *
 * @param agentId - The agent's id; the query waits until one is known.
 * @returns The TanStack Query result for `GET /api/agents/:agentId/permissions/outside-text`.
 */
export function useAgentOutsideText(agentId: string | undefined) {
  const transport = useTransport();
  return useQuery({
    queryKey: permissionKeys.agentOutsideText(agentId ?? ''),
    queryFn: () => transport.getAgentOutsideText(agentId!),
    enabled: Boolean(agentId),
  });
}

/** How a permission write reports a failure. */
export interface WriteOptions {
  /** The caller shows a failure itself, so the app-wide message stays quiet. */
  showsFailure?: boolean;
}

/** One Outside text write: a stop, or `null` to put one agent back on what it inherits. */
interface SetOutsideTextInput {
  stop: OutsideTextStop | null;
  surface: PermissionSurface;
}

/**
 * Set Outside text for everyone or one agent. Not optimistic, like every permission write: a
 * refused write leaves the control where it was. Every write refreshes every permission read.
 *
 * @param scope - Everyone, or one agent.
 * @param options - Whether the caller shows a failure itself.
 * @returns The TanStack mutation.
 */
export function useSetOutsideText(
  scope: PermissionScope,
  { showsFailure = false }: WriteOptions = {}
) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ stop, surface }: SetOutsideTextInput) => {
      if (scope.kind === 'agent') {
        return transport.setAgentOutsideText(scope.agentId, { stop, surface });
      }
      if (stop === null) throw new Error('Everyone always has a stop.');
      return transport.setOutsideText({ stop, surface });
    },
    meta: { suppressErrorToast: showsFailure },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: permissionKeys.all });
    },
  });
}
