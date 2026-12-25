/**
 * Turns whose words the runtime has not taken yet, so a Stop pressed while one
 * starts sends nothing (DOR-5295).
 *
 * A runtime can take seconds to get ready. Until it sends the words there is
 * nothing in it to interrupt, so the Stop is noted here and read at each step
 * of the start, the last time by the runtime itself just before it sends.
 *
 * @module services/session/message-dispatcher/starting-turns
 */
import { primaryOf } from '../resolution/session-key-registry.js';

/** One launch, from its beginning until its turn is over. */
interface StartingTurn {
  readonly sessionKey: string;
  stopped: boolean;
  /** The runtime has the words, or may have: a Stop is the runtime's from here. */
  sent: boolean;
}

/** Launches under way, by message id. */
const starting = new Map<string, StartingTurn>();

/** What a launch reads and tells about its own start. */
export interface StartWatch {
  /** Whether a Stop landed before the words went out. */
  stopped(): boolean;
  /** Ask for the last time: false means the words go out now. */
  lastAsk(): boolean;
  /** The launch is over, whichever way it ended. */
  done(): void;
}

/**
 * Watch one launch for a Stop.
 *
 * @param messageId - The launching message.
 * @param sessionKey - Its chat.
 */
export function watchStart(messageId: string, sessionKey: string): StartWatch {
  const turn: StartingTurn = { sessionKey, stopped: false, sent: false };
  starting.set(messageId, turn);
  return {
    stopped: () => turn.stopped,
    lastAsk: () => {
      if (!turn.stopped) turn.sent = true;
      return turn.stopped;
    },
    done: () => {
      if (starting.get(messageId) === turn) starting.delete(messageId);
    },
  };
}

/**
 * A person pressed Stop: every turn of the chat still starting sends nothing.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function stopStartingTurns(sessionId: string): void {
  for (const turn of turnsStarting(sessionId)) turn.stopped = true;
}

/**
 * Whether a Stop caught a turn of this chat before its words went out.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function stoppedAStartingTurn(sessionId: string): boolean {
  return turnsStarting(sessionId).some((turn) => turn.stopped);
}

/** The chat's launches whose words have not gone out. */
function turnsStarting(sessionId: string): StartingTurn[] {
  const key = primaryOf(sessionId);
  return [...starting.values()].filter((turn) => !turn.sent && primaryOf(turn.sessionKey) === key);
}

/**
 * Forget every launch.
 *
 * @internal Exported for testing only, through `resetMessageDispatcher`.
 */
export function forgetStartingTurns(): void {
  starting.clear();
}
