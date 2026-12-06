/**
 * Where an agent's run sent to a chat runs when that chat's work already went
 * on in a new chat because its account was out (DOR-5190): the computer face's
 * `followChat`, admission's first question.
 *
 * The chat's newest `account_out` link is followed forward, chat by chat
 * (`ChatLinkStore.followAccountMoves`), at most {@link MOVED_CHAT_MAX_HOPS}
 * times and never in a circle. The chat it lands in must be one the run may
 * write into, checked as its caller's own check would check it there: the same
 * agent's chat, never a room's (a room re-points its own seats, so no room's
 * turn is followed), and for a message one agent sends another, a chat
 * `chat_send` may write into. So following a move never reaches a chat the
 * caller could not have named itself.
 *
 * @module services/session/turn-port/follow-moved-chat
 */
import {
  MOVED_CHAT_MAX_HOPS,
  type FollowChatAnswer,
  type FollowChatRequest,
} from '@dorkos/shared/turn-account';
import type { ChatLinkStore } from '../fleet/chat-link-store.js';

/** What the may-address check reads about a chat (`SessionFacts`, as startup hands it in). */
export interface AddressFacts {
  /** Whether DorkOS has seen the chat start. */
  bound: boolean;
  /** The agent the chat belongs to, or `null`. */
  agentPath: string | null;
  /** Whether a room answers for the chat. */
  roomBound: boolean;
  /** How the chat was started, or `null`. */
  launchOrigin: string | null;
  /**
   * Whether the rooms are loaded, so `roomBound: false` means no room answers
   * for the chat. Until then nothing is followed: a seat is not known yet.
   */
  roomsWired?: boolean;
}

/** Whether a chat message may be written into a started chat (`chat_send`'s own check). */
export type ChatSendable = (facts: AddressFacts) => boolean;

/**
 * Whether a run sent to one chat may run in the chat that chat's moves led to.
 *
 * @param originKind - What started the run.
 * @param sent - The chat it was sent to.
 * @param landing - The chat the moves lead to.
 * @param isChatSendable - `chat_send`'s own check, handed in by startup.
 */
export function mayAddressLanding(
  originKind: string,
  sent: AddressFacts,
  landing: AddressFacts,
  isChatSendable: ChatSendable
): boolean {
  const otherAgent =
    sent.agentPath !== null && landing.agentPath !== null && sent.agentPath !== landing.agentPath;
  if (otherAgent) return false;
  if (landing.roomBound) return false;
  // A chat that has not started has no origin yet: what it was made from was checked.
  // A started landing chat's origin is the run that moved it on, and only a schedule, a beat
  // or a room moves one into an origin a chat message may not write into. Each runs only in
  // a chat of its own kind, which a chat message is refused before any follow, so this never
  // cancels a chat message for that origin (proven in `continue-in-new-chat.test.ts`).
  return originKind !== 'chat-message' || !landing.bound || isChatSendable(landing);
}

/**
 * Follow a chat's automatic moves for a run sent to it. Never throws: a chat
 * whose facts cannot be read, or read before the rooms are loaded, is
 * answered as not moved, and the run stays where it was sent (a chat that
 * moved is never forked twice, so it looks again soon and follows then).
 *
 * @param request - The chat, and what started the run.
 * @param deps.links - The chat links, when wired.
 * @param deps.describe - What DorkOS knows about a chat.
 * @param deps.isChatSendable - `chat_send`'s own check.
 */
export async function followMovedChat(
  request: FollowChatRequest,
  deps: {
    links: () => Pick<ChatLinkStore, 'followAccountMoves'> | undefined;
    describe: (sessionId: string) => Promise<AddressFacts>;
    isChatSendable: ChatSendable;
  }
): Promise<FollowChatAnswer> {
  const stay = { sessionId: request.sessionId, hops: 0 };
  try {
    const followed = deps.links()?.followAccountMoves(request.sessionId, MOVED_CHAT_MAX_HOPS);
    if (!followed || 'refused' in followed || followed.hops === 0) return followed ?? stay;
    const [sent, landing] = await Promise.all([
      deps.describe(request.sessionId),
      deps.describe(followed.sessionId),
    ]);
    if (landing.roomsWired !== true) return stay;
    return mayAddressLanding(request.originKind, sent, landing, deps.isChatSendable)
      ? followed
      : { refused: 'not_addressable' };
  } catch {
    return stay;
  }
}
