/**
 * Which one card a session shows while requests wait for an answer.
 *
 * @module widgets/session/model/use-shown-ask
 */
import { useCallback, useMemo, useState } from 'react';
import type { OneByOne } from '@/layers/features/chat';
import type { ToolCallState } from '@/layers/shared/model/chat-message-types';

/** What {@link useShownAsk} hands back. */
interface ShownAsk {
  /** The request in front, or `null` when nothing waits. */
  active: ToolCallState | null;
  /** The same, for the page-wide keys: `null` while the group card shows, which has none. */
  forKeys: ToolCallState | null;
  /** Every tool request waiting, in chat order. */
  pendingApprovals: ToolCallState[];
  /** Whether the group card shows, and how to move between it and one card. */
  oneByOne: OneByOne;
}

/**
 * Pick the one card to show: a question alone, one tool request, or the group card for two or more.
 *
 * The request in front keeps its place until it is answered or gone. A new one can land ahead of it
 * in the chat, and only changes the count.
 *
 * @param sessionId - The session these belong to. Another session starts over.
 * @param pending - Everything waiting for an answer, in chat order.
 */
export function useShownAsk(sessionId: string | null, pending: readonly ToolCallState[]): ShownAsk {
  const pendingApprovals = useMemo(
    () => pending.filter((call) => call.interactiveType === 'approval'),
    [pending]
  );
  const [heldId, setHeldId] = useState<string | null>(null);
  // The session whose requests are being gone through one at a time.
  const [steppingIn, setSteppingIn] = useState<string | null>(null);

  const active = pending.find((call) => call.toolCallId === heldId) ?? pending[0] ?? null;
  const activeId = active?.toolCallId ?? null;
  if (activeId !== heldId) setHeldId(activeId);

  const stepping = steppingIn !== null && steppingIn === sessionId && pendingApprovals.length > 0;
  if (steppingIn !== null && !stepping) setSteppingIn(null);

  const grouped =
    active?.interactiveType === 'approval' && pendingApprovals.length > 1 && !stepping;

  const firstId = pendingApprovals[0]?.toolCallId ?? null;
  const start = useCallback(() => {
    setHeldId(firstId);
    setSteppingIn(sessionId);
  }, [firstId, sessionId]);
  const keep = useCallback(() => setSteppingIn(sessionId), [sessionId]);
  const seeAll = useCallback(() => setSteppingIn(null), []);
  const oneByOne = useMemo(
    () => ({ grouped, start, keep, seeAll }),
    [grouped, start, keep, seeAll]
  );

  return { active, forKeys: grouped ? null : active, pendingApprovals, oneByOne };
}
