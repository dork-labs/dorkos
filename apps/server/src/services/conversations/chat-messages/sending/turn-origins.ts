/**
 * What the chat messages read and note of a turn: who started its chain, as each message carries it,
 * and the marks and level it passes on.
 *
 * @module services/conversations/chat-messages/sending/turn-origins
 */
export {
  chainOriginOf,
  marksOf,
  noteChatMinted,
  noteMessageOrigin,
  originHandedOn,
  passedOnLevelOf,
} from '../../../core/turn-power/turn-levels.js';
