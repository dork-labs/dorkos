/**
 * The Direct chat of an agent that moved to another computer (spec
 * `space-computer-contract` §9; step W20). A chat never follows its agent, so
 * the person's to-dos can't run there any more: each gets a chat of its own,
 * as every other to-do does, held to the mode set on the Direct chat. The card
 * stays in the Direct chat and leads to the chat the work runs in.
 *
 * Until the Direct chat itself opens again where its agent runs; that change
 * takes this out.
 *
 * @module services/todos/turns/direct-chat-place
 */
import type {
  TurnPermissionBound,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';

/** What a to-do asks about the Direct chat it would run in. */
export interface DirectChatPlace {
  /**
   * Whether the chat stays for good on a computer its agent left. A throw means
   * nobody knows, and the to-do does not start.
   *
   * @param sessionId - The Direct chat.
   * @param agentId - Its agent.
   */
  staysBehind(sessionId: string, agentId: string): boolean;
  /**
   * The level of the mode set on the chat: `undefined` when none is, the
   * strictest when it can't be read.
   *
   * @param sessionId - The Direct chat.
   */
  modeLevel(sessionId: string): TurnPermissionLevel | undefined;
}

/** Where the person's to-do runs. */
export interface TodoPlace {
  /** Whether it runs in the Direct chat. */
  inChat: boolean;
  /** The Direct chat's own level, held to in the chat the to-do gets instead. */
  heldTo?: TurnPermissionLevel | undefined;
  /** Asked again in the write that starts the turn: whether the place is still right. */
  stillHolds(): boolean;
}

/**
 * Where a person's own to-do runs now.
 *
 * @param place - Reads the Direct chat's place; absent, it always takes the turn.
 * @param sessionId - The Direct chat.
 * @param agentId - Its agent.
 */
export function todoPlaceNow(
  place: DirectChatPlace | undefined,
  sessionId: string,
  agentId: string
): TodoPlace {
  if (!place) return { inChat: true, stillHolds: () => true };
  const left = place.staysBehind(sessionId, agentId);
  return {
    inChat: !left,
    ...(left ? { heldTo: place.modeLevel(sessionId) } : {}),
    stillHolds: () => {
      try {
        return place.staysBehind(sessionId, agentId) === left;
      } catch {
        // The next pass asks again, and says why when it still can't be read.
        return false;
      }
    },
  };
}

/**
 * A ceiling with one more bound, so each still holds.
 *
 * @param ceiling - The ceiling.
 * @param level - The bound to add, if any.
 */
export function alsoHeldTo(
  ceiling: TurnPermissionCeiling,
  level: TurnPermissionLevel | undefined
): TurnPermissionCeiling {
  if (!level) return ceiling;
  const bounds = Array.isArray(ceiling) ? ceiling : [ceiling as TurnPermissionBound];
  return [...bounds, level];
}
