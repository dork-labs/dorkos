import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AnswerOwnerMadeMovedBody,
  AnswerOwnerMadePromptBody,
  SetOwnerMadeBody,
} from '@dorkos/shared/permissions';
import { useTransport } from '@/layers/shared/model';
import { permissionKeys } from './permission-keys';

/**
 * Every agent, where it came from and whether it counts as made by the owner,
 * plus whether to ask the one-time question (spec `fewer-asks` §7.3).
 *
 * @returns The TanStack Query result for `GET /api/permissions/owner-made`.
 */
export function useOwnerMade() {
  const transport = useTransport();
  return useQuery({
    queryKey: permissionKeys.ownerMade(),
    queryFn: () => transport.listOwnerMade(),
  });
}

/** One mark: which agent, and whether the person made it. */
export interface SetOwnerMadeInput extends SetOwnerMadeBody {
  agentId: string;
}

/**
 * Mark one agent as made by the owner, or not. Not optimistic: marking waits
 * on the owner's confirmation, and a cancelled or refused mark must leave the
 * switch where it was. Every write refreshes the list, the history and every
 * agent's permission view, since a mark changes what the agent inherits.
 *
 * @returns The TanStack mutation.
 */
export function useSetOwnerMade() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ agentId, ...body }: SetOwnerMadeInput) => transport.setOwnerMade(agentId, body),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: permissionKeys.all });
    },
  });
}

/**
 * Answer "Which of these agents did you make?" once: confirm the ticked agents,
 * or dismiss it. Refreshes the list, so the question goes away, and the history.
 *
 * @returns The TanStack mutation.
 */
export function useAnswerOwnerMadePrompt() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: AnswerOwnerMadePromptBody) => transport.answerOwnerMadePrompt(body),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: permissionKeys.all });
    },
  });
}

/**
 * Answer the Inbox notice for marked agents that moved: mark some again, leave
 * the rest. Not optimistic, for the reason {@link useSetOwnerMade} is not.
 * Refreshes the list, so the notice goes, and the history.
 *
 * @returns The TanStack mutation.
 */
export function useAnswerOwnerMadeMoved() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: AnswerOwnerMadeMovedBody) => transport.answerOwnerMadeMoved(body),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: permissionKeys.all });
    },
  });
}
