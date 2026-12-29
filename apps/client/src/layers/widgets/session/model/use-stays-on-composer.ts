import { useCallback, useEffect } from 'react';
import type { ComponentProps } from 'react';
import type { Session } from '@dorkos/shared/types';
import {
  useDirectoryState,
  useSessionRow,
  useSessionStreamStore,
  useStartNewSession,
} from '@/layers/entities/session';
import type { Conversation } from '@/layers/features/conversation';

/** The composer's own closed state: why it can't send, and what to do instead. */
type ClosedComposer = Pick<
  ComponentProps<typeof Conversation.Composer>['input'],
  'canSubmit' | 'canSubmitReason' | 'canSubmitAction'
>;

const staysOnOf = (session: Session) => session.staysOn ?? null;

/**
 * The composer of a chat whose agent has moved to another computer (spec
 * `space-computer-contract` §9): closed, saying where the chat stays, with a
 * **New chat** button. `null` for every other chat. Messages already waiting
 * keep their rows, to copy or remove.
 *
 * The move can happen while the chat is open. The first message that waits for
 * it is how this window hears of it, so the chat is read again then.
 *
 * @param sessionId - The chat.
 */
export function useStaysOnComposer(sessionId: string): ClosedComposer | null {
  const { data: staysOn, refetch } = useSessionRow(sessionId || null, { select: staysOnOf });
  const [cwd] = useDirectoryState();
  const startNewSession = useStartNewSession();
  const waits = useSessionStreamStore(
    useCallback(
      (s) =>
        s.sessions[sessionId]?.runs.some(
          (run) => run.status === 'queued' && run.waitReason === 'bound_elsewhere'
        ) ?? false,
      [sessionId]
    )
  );
  useEffect(() => {
    if (waits) void refetch();
  }, [waits, refetch]);

  if (!staysOn) return null;
  return {
    canSubmit: false,
    canSubmitReason: `This chat stays on ${staysOn.computerName ?? 'another computer'}.`,
    canSubmitAction: { label: 'New chat', onClick: () => startNewSession(cwd ?? undefined) },
  };
}
