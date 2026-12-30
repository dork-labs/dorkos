/**
 * An agent's beat chat once the agent has moved to another computer (spec
 * `space-computer-contract` §9; step W20). A chat never follows its agent, so
 * the day's beat chat takes no more turns: the next beat opens a new one, and
 * the day's later beats run there.
 *
 * The new chat holds none of the old one's words, so none of its records go
 * along; what a beat reads of earlier beats brings its own marks
 * (`raises/beat-marks.ts`). The mode a person set on the old chat still
 * counts: from the move to the end of the day, each beat runs no looser than
 * any of that day's earlier beat chats.
 *
 * @module services/heartbeats/moved-chat/moved-beat-chat
 */
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { resolveBeatChat, type BeatChat } from '../beat-chat.js';

/** The day's beat chats, and the one the next beat runs in. */
export interface BeatChatOfDay {
  /** The agent. */
  agentId: string;
  /** The chat the beat runs in. */
  sessionId: string;
  /** The day it belongs to, `YYYY-MM-DD`. */
  date: string;
  /** The zone that day is read in. */
  zone: string;
}

/** Where beat chats stay, and how strict the day's earlier ones were. */
export interface BeatChatPlaces {
  /**
   * Whether a chat stays for good on a computer its agent left. A throw means
   * nobody knows, and the beat does not run.
   *
   * @param sessionId - The chat.
   * @param agentId - The agent.
   */
  staysBehind(sessionId: string, agentId: string): boolean;
  /**
   * The strictest mode set on the day's earlier beat chats, once the agent has
   * moved that day; `undefined` when it has not, or none had a mode.
   *
   * @param chat - The beat's own chat and its day.
   */
  heldTo(chat: BeatChatOfDay): TurnPermissionLevel | undefined;
}

/**
 * The chat an agent's next beat runs in: the day's stored one, or a new one when
 * the day has none, or when it stays on a computer the agent left.
 *
 * @param deps - Where beat chats stay (absent, every chat takes a turn) and how ids are minted.
 * @param deps.chatPlaces - Where beat chats stay.
 * @param deps.mintId - Mints a chat id.
 * @param agentId - The agent.
 * @param stored - Its stored beat chat and that chat's date.
 * @param now - The moment, epoch ms.
 * @param zone - The chain person's IANA zone.
 */
export function beatChatNow(
  deps: { chatPlaces?: BeatChatPlaces; mintId?: () => string },
  agentId: string,
  stored: Parameters<typeof resolveBeatChat>[0],
  now: number,
  zone: string
): BeatChat {
  const at = new Date(now);
  const chat = resolveBeatChat(stored, at, zone, deps.mintId);
  const left = !chat.isNew && deps.chatPlaces?.staysBehind(chat.sessionId, agentId);
  return left ? resolveBeatChat(undefined, at, zone, deps.mintId) : chat;
}
