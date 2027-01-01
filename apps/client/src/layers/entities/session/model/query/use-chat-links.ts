/**
 * A chat continued on another runtime (ADR `261130-135004`): which runtimes a
 * started chat can continue on, the move itself, and the links it leaves.
 *
 * @module entities/session/model/query/use-chat-links
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { ContinueOnRuntimeResponse } from '@dorkos/shared/chat-links';
import { useAppStore, useTransport } from '@/layers/shared/model';
import { newSessionTarget } from '@/layers/shared/lib';
import { beginSessionNavigation } from '../../lib/session-navigation-intent';
import { useLiveLocation } from '../navigation/use-live-location';

/** Query keys for a chat's links and the runtimes it can move to. */
const chatLinkKeys = {
  links: (sessionId: string | null) => ['chat-links', sessionId] as const,
  targets: (sessionId: string | null) => ['runtime-move-targets', sessionId] as const,
};

/**
 * Where a chat came from and where it went, for its "Continued" lines.
 *
 * @param sessionId - The chat, or null for none.
 */
export function useChatLinks(sessionId: string | null) {
  const transport = useTransport();
  return useQuery({
    queryKey: chatLinkKeys.links(sessionId),
    queryFn: () => transport.getChatLinks(sessionId!),
    enabled: sessionId !== null,
    staleTime: 30_000,
  });
}

/**
 * Every other runtime, and whether this started chat can continue there.
 * Read only while the runtime menu is open.
 *
 * @param sessionId - The started chat, or null for none.
 * @param enabled - Whether to read now.
 */
export function useRuntimeMoveTargets(sessionId: string | null, enabled: boolean) {
  const transport = useTransport();
  return useQuery({
    queryKey: chatLinkKeys.targets(sessionId),
    queryFn: () => transport.getRuntimeMoveTargets(sessionId!),
    enabled: enabled && sessionId !== null,
  });
}

/**
 * Continue a started chat on another runtime and open the new chat. Nothing
 * runs there until the person sends a message; the first send binds it to
 * the runtime picked.
 *
 * @param sessionId - The started chat.
 */
export function useContinueOnRuntime(sessionId: string) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const readLocation = useLiveLocation();
  const setPendingRuntime = useAppStore((s) => s.setPendingRuntime);
  const move = useMutation({
    mutationFn: ({
      from,
      runtime,
    }: {
      from: string;
      runtime: string;
      isStillWanted: () => boolean;
    }) => transport.continueOnRuntime(from, runtime),
    onSuccess: async (moved: ContinueOnRuntimeResponse, { from, isStillWanted }) => {
      // The server kept the link even if the person has since opened another chat.
      void queryClient.invalidateQueries({ queryKey: chatLinkKeys.links(from) });
      if (!isStillWanted()) return;
      const target = await newSessionTarget(transport, {
        dir: moved.cwd,
        session: moved.sessionId,
        runtime: moved.runtime,
      });
      if (!isStillWanted()) return;
      setPendingRuntime({ sessionId: moved.sessionId, type: moved.runtime });
      await navigate(target);
    },
  });
  return {
    error: move.error,
    isPending: move.isPending,
    start: (runtime: string, onSuccess: () => void) =>
      move.mutate(
        { from: sessionId, runtime, isStillWanted: beginSessionNavigation(readLocation) },
        { onSuccess }
      ),
  };
}
