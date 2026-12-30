/**
 * Whether a message from a chat app can become a turn (spec
 * `space-computer-contract` §9, step W18). A chat stays on the computer it runs
 * on, so once its agent runs on another one the chat takes no new turn, and a
 * new chat opened here could take none either. The router asks before it opens
 * or feeds a chat, so a refused message leaves nothing behind. A message sent
 * straight to a chat's address on the bus is asked about as its turn starts
 * (`port-runtime.ts`).
 *
 * @module services/relay/relay-turns/chat-takes-turns
 */

/** Where chats and agents run, as startup hands it in. */
export interface RelayPlaces {
  /** Where a chat stays after its agent left, or `undefined` when it can take a turn. */
  staysOn: (sessionId: string) => object | undefined;
  /** Whether an agent runs on another computer now. */
  agentRunsElsewhere: (agentId: string) => boolean;
  /** Tell the owner that a connection's messages are refused. */
  tellOwner: (refused: { connectionId: string; agentId: string }) => void;
}

/** With one computer, every chat runs here. */
const ONE_COMPUTER: RelayPlaces = {
  staysOn: () => undefined,
  agentRunsElsewhere: () => false,
  tellOwner: () => {},
};

let places: RelayPlaces = ONE_COMPUTER;

/** The connections whose owner has been told, since this process started. */
const told = new Set<string>();

/**
 * Wire where chats and agents run. Startup calls it once, beside the turn port.
 *
 * @param reads - The reads and the owner's notice, or `undefined` to take them back.
 */
export function setRelayPlaces(reads: RelayPlaces | undefined): void {
  places = reads ?? ONE_COMPUTER;
  told.clear();
}

/**
 * Whether a chat can take a turn: it does not stay on a computer its agent left.
 *
 * @param sessionId - The chat, by any of its ids.
 */
export function keptChatTakesTurns(sessionId: string): boolean {
  return places.staysOn(sessionId) === undefined;
}

/**
 * Whether a message to a connection's agent can start a turn.
 *
 * @param agentId - The connection's agent.
 * @param keptChat - The chat the connection keeps for this conversation, when it has one.
 */
export function chatTakesTurns(agentId: string, keptChat: string | undefined): boolean {
  if (keptChat !== undefined) return keptChatTakesTurns(keptChat);
  return !places.agentRunsElsewhere(agentId);
}

/**
 * Tell the owner, once for each connection, that its messages are refused.
 *
 * @param connectionId - The connection.
 * @param agentId - Its agent.
 */
export function tellOwnerOnce(connectionId: string, agentId: string): void {
  if (told.has(connectionId)) return;
  told.add(connectionId);
  places.tellOwner({ connectionId, agentId });
}
