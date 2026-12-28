/**
 * The one rule for the mark a turn starts with, from its origin alone (spec
 * `one-wake-and-watchers` §6.4). The space side records its answer on the run
 * at acceptance; the computer applies the same rule to the origin it receives
 * (a room turn excepted: its outside author is marked by the room's own words),
 * and may add a mark it learns later, never remove one.
 *
 * @module shared/turn-origin-marks
 */
import type { TurnOrigin } from './turn-origin.js';

/**
 * Whether a turn started by `origin` carries the outside mark from the start.
 *
 * Exhaustive by construction: a new {@link TurnOrigin} member fails to compile
 * here until somebody decides. It keeps today's behaviour for every member.
 * Origins answering false may still carry a mark from their own source (a
 * relay binding's sender, the sending chat of a chat message, the work a
 * carry-over or a beat continues); this rule never removes one.
 *
 * @param origin - What is starting the turn.
 * @returns True when the turn's words are outside words from the start.
 */
export function originCarriesOutsideWords(origin: TurnOrigin): boolean {
  switch (origin.kind) {
    case 'watcher-wake':
    case 'extension-message':
    case 'extension-start':
    case 'connector-event':
    case 'outside-sender':
      return true;
    case 'room':
      return origin.externalAuthor;
    // A program's or a peer's words are outside words unless its owner trusted
    // them; an agent's carry its own turn's mark; the person's carry none
    // (spec `send-to-an-agent` §7.2).
    case 'direct-send':
      // A peer is outside whatever its trust flag says (spec §7.1: never trusted).
      if (origin.marked || origin.caller === 'peer') return true;
      return origin.caller === 'program' && !origin.wordsTrusted;
    case 'interactive':
    case 'session-relay':
    case 'schedule':
    case 'relay-binding':
    case 'agent-dm':
    case 'agent-launch':
    case 'chat-message':
    case 'account-handoff':
    case 'account-resume':
    case 'resume':
    case 'heartbeat':
    case 'refused-schedule':
    case 'test-harness':
      return false;
    default: {
      const unhandled: never = origin;
      throw new Error(`unhandled turn origin: ${JSON.stringify(unhandled)}`);
    }
  }
}
