/**
 * Whether a turn read words DorkOS can't vouch for: the one signal the actions
 * that refuse such a turn outright ask (DOR-4587). `update_agent_config` refuses
 * it before any card, and so does a raise of how many agent chats run at once
 * (`../agent-chats/max-agent-chats.ts`), so both ask this one function.
 *
 * @module services/core/operator/outside-words/outside-words-turn
 */
import { marksOf } from '../../turn-power/turn-levels.js';
import { marksHold } from '../../turn-power/turn-marks.js';
import { chatReadOutsideWords } from '../../turn-power/chat-outside-words.js';

/** The calling turn, as the rule reads it. */
export interface OutsideWordsTurn {
  /** The calling chat, when the surface has one. */
  sessionId?: string;
  /** The calling agent's home, when DorkOS verified one. */
  agentPath?: string;
}

/**
 * Whether the calling turn read words DorkOS can't vouch for: a mark, a room
 * turn that answered a stranger, an outside launch origin, or a hop from any of
 * those.
 *
 * @param turn - The calling turn.
 */
export function turnReadOutsideWords(turn: OutsideWordsTurn): boolean {
  return (
    marksHold(marksOf(turn.sessionId, turn.agentPath)) ||
    chatReadOutsideWords(turn.sessionId, turn.agentPath)
  );
}
