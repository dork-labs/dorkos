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
  staysOn: (sessionId: string, agentId?: string) => object | undefined;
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

/** A message refused because its chat takes no turn: the chat, and the agent it was for. */
export interface ChatRefusal {
  readonly sessionId: string;
  readonly agentId?: string;
}

/** How many refusals, and how many told chats and senders, are remembered; the oldest go first. */
const REMEMBERED = 1_000;

/** The refused messages whose undelivered notice has not come yet, by message id. */
const refusals = new Map<string, ChatRefusal>();

/** Each chat and sender the owner has been told about, since this process started. */
const toldSenders = new Set<string>();

/** Drop the oldest entry of a collection past its bound. */
function bound(kept: Map<string, unknown> | Set<string>): void {
  if (kept.size > REMEMBERED) kept.delete(kept.keys().next().value!);
}

/**
 * Wire where chats and agents run. Startup calls it once, beside the turn port.
 *
 * @param reads - The reads and the owner's notice, or `undefined` to take them back.
 */
export function setRelayPlaces(reads: RelayPlaces | undefined): void {
  places = reads ?? ONE_COMPUTER;
  told.clear();
  refusals.clear();
  toldSenders.clear();
}

/**
 * Whether a chat can take a turn: it does not stay on a computer its agent left.
 *
 * @param sessionId - The chat, by any of its ids.
 * @param agentId - The agent the message is for, when known: a chat may have no agent on record.
 */
export function keptChatTakesTurns(sessionId: string, agentId?: string): boolean {
  return places.staysOn(sessionId, agentId) === undefined;
}

/**
 * Whether a message to a connection's agent can start a turn.
 *
 * @param agentId - The connection's agent.
 * @param keptChat - The chat the connection keeps for this conversation, when it has one.
 */
export function chatTakesTurns(agentId: string, keptChat: string | undefined): boolean {
  if (keptChat !== undefined) return keptChatTakesTurns(keptChat, agentId);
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

/**
 * Note that a message was refused because its chat takes no turn, for the
 * notice its dead letter raises.
 *
 * @param messageId - The message.
 * @param refusal - The chat, and the agent the message was for.
 */
export function noteChatRefusal(messageId: string, refusal: ChatRefusal): void {
  refusals.set(messageId, refusal);
  bound(refusals);
}

/**
 * What an undelivered message's notice should say. Read once per dead letter.
 * Only this refusal is told once for each chat and sender: any other message
 * keeps its own notice, and every refused one stays in the dead letters.
 *
 * @param messageId - The message.
 * @param from - Who sent it.
 * @returns The refusal, `'told'` when the owner already heard of this chat and
 *   sender, or `undefined` for a message that failed for any other reason.
 */
export function takeChatRefusal(messageId: string, from: string): ChatRefusal | 'told' | undefined {
  const refusal = refusals.get(messageId);
  if (!refusal) return undefined;
  refusals.delete(messageId);
  const key = `${refusal.sessionId}\n${from}`;
  if (toldSenders.has(key)) return 'told';
  toldSenders.add(key);
  bound(toldSenders);
  return refusal;
}
