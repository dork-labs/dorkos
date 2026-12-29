/**
 * Messages one chat sends another (spec `spin-off-chats`, ADR 261009-171114):
 * the wire shapes the app draws "From <agent> · <chat>" and the Sent card
 * from, the tool names that render as conversation rather than tool calls, and
 * the fence the receiving agent reads the words in.
 *
 * ## Who sent a message is the server's answer, never the text's
 *
 * The receiving agent reads the words inside a nonce fence
 * ({@link CHAT_MESSAGE_FENCE_LABEL}). The fence is for the MODEL: it tells it
 * the words came from another chat and not the person. The app never trusts
 * it. A sender is shown only from a {@link ChatMessageStamp} the server
 * attached after matching the fence's nonce to its own record of the send, so
 * somebody who types a fence by hand gets plain text, not a forged sender.
 *
 * @module shared/chat-messages
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import { BackgroundEndReasonSchema } from './owed-notes-context.js';

extendZodWithOpenApiOnce();

/** Where a chat is, in the words a reader needs. */
export const ChatStateSchema = z.enum([
  'running',
  'needs-you',
  'done',
  'failed',
  'stopped',
  'paused-at-limit',
  'idle',
  'never-started',
]);
/** A chat's reported state, including a spin-off whose first turn missed its deadline. */
export type ChatState = z.infer<typeof ChatStateSchema>;

/** The tool a chat sends another chat a message with. */
export const CHAT_SEND_TOOL = 'chat_send';
/** The tool a chat reads another chat with. */
export const CHAT_READ_TOOL = 'chat_read';
/** The tool a chat stops another chat's running turn with. */
export const CHAT_STOP_TOOL = 'chat_stop';
/** The tool a chat starts a spin-off chat with. */
export const SESSION_START_TOOL = 'session_start';

/**
 * The tools whose calls are conversation, not tool use: the app renders them
 * as a Sent card, never hides them with tool calls, and never folds them into a
 * tool group (spec `spin-off-chats` §6).
 */
export const MESSAGING_TOOL_NAMES: ReadonlySet<string> = new Set([
  CHAT_SEND_TOOL,
  CHAT_STOP_TOOL,
  SESSION_START_TOOL,
]);

/**
 * Whether a tool call is one of {@link MESSAGING_TOOL_NAMES}, bare or under
 * the DorkOS server prefix a runtime puts on it (`mcp__dorkos__chat_send`,
 * `dorkos_chat_send`, `dorkos.chat_send`). Another server's tool of the same
 * name never matches.
 *
 * @param toolName - The tool name as the runtime reported it.
 */
export function isMessagingToolName(toolName: string): boolean {
  return messagingToolOf(toolName) !== null;
}

/**
 * The bare messaging tool a call names, or null when it names none.
 *
 * @param toolName - The tool name as the runtime reported it.
 */
export function messagingToolOf(toolName: string): string | null {
  // Anchored to the DorkOS server's own prefixes: another MCP server's
  // `mcp__other__chat_send` is its tool, not a message to a chat.
  for (const name of MESSAGING_TOOL_NAMES) {
    if (
      toolName === name ||
      toolName === `mcp__dorkos__${name}` ||
      toolName === `dorkos_${name}` ||
      toolName === `dorkos.${name}`
    ) {
      return name;
    }
  }
  return null;
}

/** What a chat message is. */
export const ChatMessageKindSchema = z
  .enum(['message', 'report', 'start', 'stop'])
  .openapi('ChatMessageKind');

/** One of {@link ChatMessageKindSchema}. */
export type ChatMessageKind = z.infer<typeof ChatMessageKindSchema>;

/** How a sender asked for a message to arrive. */
export const ChatDeliverySchema = z.enum(['queue', 'steer', 'interrupt']).openapi('ChatDelivery');

/** One of {@link ChatDeliverySchema}. */
export type ChatDelivery = z.infer<typeof ChatDeliverySchema>;

/** Where a chat message is now. */
export const ChatMessageStatusSchema = z
  .enum(['queued', 'delivered', 'steered', 'working', 'replied', 'failed'])
  .openapi('ChatMessageStatus');

/** One of {@link ChatMessageStatusSchema}. */
export type ChatMessageStatus = z.infer<typeof ChatMessageStatusSchema>;

/** The chat and agent a message came from, as the server recorded them. */
export const ChatMessageSenderSchema = z
  .object({
    /** The sending chat's id. */
    chatId: z.string(),
    /** The sending chat's title when it sent, when it had one. */
    chatTitle: z.string().optional(),
    /** The sending agent's Mesh id, when Mesh knew it. */
    agentId: z.string().optional(),
    /** The sending agent's name when it sent. */
    agentName: z.string(),
  })
  .openapi('ChatMessageSender');

/** One of {@link ChatMessageSenderSchema}. */
export type ChatMessageSender = z.infer<typeof ChatMessageSenderSchema>;

/**
 * One message another chat sent, as a queued row shows it to a person
 * (DOR-3060): who sent it, from which chat, and their words, never the fenced
 * envelope the model gets. A queued row carries one entry until the dispatcher
 * joins adjacent agent rows as their turn drains; the surviving row then
 * carries every joined entry in order. The words are the sender's: a client
 * renders them as plain text, with no markdown and no links.
 */
export const QueuedChatEntrySchema = z
  .object({
    /** The chat message's id (the sender's receipt id), the per-message action key. */
    id: z.string(),
    /** What it is. */
    kind: ChatMessageKindSchema,
    /** Who sent it, as the server recorded them. */
    from: ChatMessageSenderSchema,
    /** The sender's `chat_send` summary, when it gave one. */
    summary: z.string().optional(),
    /** The sender's words, never the fence. */
    text: z.string(),
    /**
     * Set on a row written before this shape existed whose sender could not be
     * found again: the sender reads "Another chat" and nothing links anywhere.
     */
    legacy: z.literal(true).optional(),
  })
  .openapi('QueuedChatEntry');

/** One of {@link QueuedChatEntrySchema}. */
export type QueuedChatEntry = z.infer<typeof QueuedChatEntrySchema>;

/**
 * One message another chat sent, stamped by the server onto the user message
 * that carried it. A user message can carry several when agent messages that
 * waited together ran as one turn.
 */
export const ChatMessageStampSchema = z
  .object({
    /** The chat message's id (the sender's receipt id). */
    id: z.string(),
    /** What it is. */
    kind: ChatMessageKindSchema,
    /** Who sent it. */
    from: ChatMessageSenderSchema,
    /** The words, as the sender wrote them (markdown). */
    text: z.string(),
    /** How it was asked to arrive. */
    delivery: ChatDeliverySchema,
    /** Where it is now. */
    status: ChatMessageStatusSchema,
    /** The chat message it answers, when it answers one. */
    replyToId: z.string().optional(),
    /** When it was sent (ISO 8601). */
    sentAt: z.string(),
  })
  .openapi('ChatMessageStamp');

/** One of {@link ChatMessageStampSchema}. */
export type ChatMessageStamp = z.infer<typeof ChatMessageStampSchema>;

/**
 * Who wrote a room message, as the room's own author record says (DOR-2113).
 * Never read from the words the agent was handed.
 */
export const RoomMessageAuthorSchema = z
  .object({
    /** The room author's id. */
    id: z.string(),
    /** A person, an agent, or the room itself. */
    kind: z.enum(['human', 'agent', 'system']),
    /** The name the room shows for them. */
    displayName: z.string(),
    /** Their `@` handle, or null when they have none. */
    handle: z.string().nullable(),
    /** Their emoji face, when they chose one. */
    emoji: z.string().optional(),
    /** Their identity colour, when they chose one. */
    color: z.string().optional(),
    /** Agents only: the agent's Mesh id, when the room knows it, for its face. */
    agentId: z.string().optional(),
    /** True when this is the person who owns this DorkOS: their own words. */
    you: z.boolean(),
  })
  .openapi('RoomMessageAuthor');

/** One of {@link RoomMessageAuthorSchema}. */
export type RoomMessageAuthor = z.infer<typeof RoomMessageAuthorSchema>;

/** The longest item id a forward may name. */
export const FORWARD_ITEM_ID_MAX = 200;

/**
 * What an item id may be made of: letters, digits and `. _ : / -`. An id is
 * printed beside the person's words for the agent, so it may carry no
 * brackets, spaces or punctuation that could read as more of their message.
 */
export const FORWARD_ITEM_ID_PATTERN = /^[A-Za-z0-9._:/-]+$/;

/** The longest item title a forward may show. */
export const FORWARD_ITEM_TITLE_MAX = 200;

/**
 * Where a person's forwarded comment came from (DOR-3325): the mini app they
 * typed it in, and the item they typed it on. Shown as a muted "via {app} ·
 * {item}" line ABOVE the message, never inside its text, because only the
 * typed words are the person's.
 *
 * `appName` is the mini app's manifest name at the time of the forward.
 * `itemTitle` is the app's own label for the item, written by whoever writes
 * the app's items (often an agent), so it is data from the app: the app draws
 * it as quoted text marked "from {app}", and an agent reads it the same way.
 */
export const ForwardViaSchema = z
  .object({
    /** The mini app's id. */
    extensionId: z.string(),
    /** The mini app's name, as the person saw it. */
    appName: z.string(),
    /** The item the comment was typed on, by the app's own id. */
    itemId: z.string().max(FORWARD_ITEM_ID_MAX).regex(FORWARD_ITEM_ID_PATTERN),
    /** The app's label for that item, when it sent one. Data from the app. */
    itemTitle: z.string().max(FORWARD_ITEM_TITLE_MAX).optional(),
  })
  .openapi('ForwardVia');

/** One of {@link ForwardViaSchema}. */
export type ForwardVia = z.infer<typeof ForwardViaSchema>;

/**
 * The room message a user message carried into a room-attached chat (DOR-2113).
 *
 * A room turn's prompt is the post, word for word, so nothing in the text can
 * say who wrote it. The runtime records only WHICH entry the turn answered
 * (`roomId` and `entryId`); the server fills in the room and the author at the
 * wire boundary from its own records. A stamp the server could not fill (the
 * entry is gone) keeps the ids alone, and the app still never draws it as the
 * person's own.
 */
export const RoomMessageStampSchema = z
  .object({
    /** The room the message was posted in. */
    roomId: z.string(),
    /** The room entry the turn answered. */
    entryId: z.string(),
    /** The room's name as people see it (`#general`, or a DM's title). */
    roomLabel: z.string().optional(),
    /** Who posted it. Absent when the room no longer has the entry. */
    author: RoomMessageAuthorSchema.optional(),
    /**
     * The mini app the person typed this in, when it is a forwarded comment
     * (DOR-3325). Filled from the room's own record of the entry, never from
     * the text.
     */
    via: ForwardViaSchema.optional(),
  })
  .openapi('RoomMessageStamp');

/** One of {@link RoomMessageStampSchema}. */
export type RoomMessageStamp = z.infer<typeof RoomMessageStampSchema>;

/**
 * The sentence every heartbeat prompt opens with. The prompt builder writes it
 * and the server reads it back, so a heartbeat is never shown as the person's.
 */
export const HEARTBEAT_PROMPT_OPENING =
  'This is a heartbeat, not a message from a person. Nobody is waiting on a reply.';

/**
 * Where a user message came from when a person in this chat did not type it
 * (DOR-3019). Filled in by the server; the app draws the source from here,
 * never "You".
 */
export const PromptSourceSchema = z
  .object({
    /**
     * `schedule` and `heartbeat` are DorkOS itself; `agent` and `external` are
     * machines reaching in over Relay; `channel` is a person on a connection;
     * `wake` is a watcher (a mini app) waking the chat that asked it, matched
     * by its fence's nonce to a fire of this chat (spec `one-wake-and-watchers` §8.4).
     */
    kind: z.enum(['schedule', 'heartbeat', 'agent', 'external', 'channel', 'wake']),
    /** The schedule's name, or who sent it (a wake's mini app), when that is known. */
    label: z.string().optional(),
  })
  .openapi('PromptSource');

/** One of {@link PromptSourceSchema}. */
export type PromptSource = z.infer<typeof PromptSourceSchema>;

/**
 * A chat message as its SENDER sees it: what the Sent card in the sending chat
 * draws, read by the receipt id a tool call returned.
 */
export const SentChatMessageSchema = z
  .object({
    /** The receipt id. */
    id: z.string(),
    /** What it is. */
    kind: ChatMessageKindSchema,
    /** The receiving chat. */
    to: z.object({
      /** Its id. */
      chatId: z.string(),
      /** Its title, when it has one. */
      chatTitle: z.string().optional(),
      /** Its agent's name, when known. */
      agentName: z.string().optional(),
      /** Its agent's Mesh id, when known. */
      agentId: z.string().optional(),
    }),
    /** The words. */
    text: z.string(),
    /** The one-line label the sender wrote, when it wrote one. */
    summary: z.string().optional(),
    /** How it was asked to arrive. */
    delivery: ChatDeliverySchema,
    /** Where it is now. */
    status: ChatMessageStatusSchema,
    /** Its place in the receiving chat's queue while it waits (1 is next). */
    position: z.number().int().positive().optional(),
    /** Since when it has waited for a free agent on its computer, once that is a minute (ISO 8601). */
    waitingForAgentSince: z.string().optional(),
    /** Why it failed, in plain words. */
    failureReason: z.string().optional(),
    /** The receiving chat's reply to it, when one came back. */
    replyId: z.string().optional(),
    /** When it was sent (ISO 8601). */
    sentAt: z.string(),
  })
  .openapi('SentChatMessage');

/** One of {@link SentChatMessageSchema}. */
export type SentChatMessage = z.infer<typeof SentChatMessageSchema>;

/**
 * Who stopped a chat, when another chat's agent did: the line the stopped chat
 * shows, "Stopped by <agent> · <chat>: <reason>".
 */
export const ChatStopNoticeSchema = z
  .object({
    /** The chat message id of the stop. */
    id: z.string(),
    /**
     * Who stopped it: another chat's agent. Absent on a person's "Stop all
     * background work" line (`background`).
     */
    by: ChatMessageSenderSchema.optional(),
    /**
     * Set when the chat's background work was stopped (DOR-3844), by a person
     * or by DorkOS (`ending`):
     * `ended` when DorkOS saw it all stop, `may-remain` when some may still run.
     */
    background: z.enum(['ended', 'may-remain']).optional(),
    /**
     * Set when DorkOS itself ended the background work (DOR-3844): why. Absent
     * on a person's "Stop all background work".
     */
    ending: BackgroundEndReasonSchema.optional(),
    /** How many background jobs DorkOS ended, beside `ending`. */
    jobs: z.number().int().positive().optional(),
    /** Why, when a reason was given. */
    reason: z.string().optional(),
    /** When (ISO 8601). */
    at: z.string(),
  })
  .openapi('ChatStopNotice');

/** One of {@link ChatStopNoticeSchema}. */
export type ChatStopNotice = z.infer<typeof ChatStopNoticeSchema>;

/** The label on both markers of the fence a chat message is read in. */
export const CHAT_MESSAGE_FENCE_LABEL = 'CHAT MESSAGE';

/** The fence markers, with the nonce captured. Hex, as `mintFenceNonce` makes it. */
const FENCE_PATTERN = new RegExp(
  `--- BEGIN ${CHAT_MESSAGE_FENCE_LABEL} ([0-9a-f]{8}) ---[\\s\\S]*?--- END ${CHAT_MESSAGE_FENCE_LABEL} \\1 ---`,
  'g'
);

/**
 * The nonces of every complete chat-message fence in a message, in order.
 *
 * Only a shape: a nonce found here means nothing until the server matches it
 * to its own record for the receiving chat (see the module doc).
 *
 * @param content - A user message's raw text.
 */
export function chatMessageFenceNonces(content: string): string[] {
  const nonces: string[] = [];
  for (const match of content.matchAll(FENCE_PATTERN)) {
    if (match[1]) nonces.push(match[1]);
  }
  return nonces;
}

/**
 * A chat's messaging, as its windows draw it (`GET /api/sessions/:id/chat-messages`):
 * the Sent cards for what it sent, and the "Stopped by" lines for the times
 * another chat stopped it. Replaced whole on every `chat_activity` nudge.
 */
export const ChatActivityResponseSchema = z
  .object({
    /** What this chat sent, oldest first. */
    sent: z.array(SentChatMessageSchema),
    /** Times another chat stopped this one, oldest first. */
    stops: z.array(ChatStopNoticeSchema),
  })
  .openapi('ChatActivityResponse');

/** One of {@link ChatActivityResponseSchema}. */
export type ChatActivityResponse = z.infer<typeof ChatActivityResponseSchema>;

/**
 * The words of the first chat-message fence in a message, without the fence,
 * its preamble or its header — what a title is derived from, so a spin-off is
 * named after its first message rather than the constant line before it.
 * Null when the message carries no chat-message fence.
 *
 * Like {@link chatMessageFenceNonces}, a shape only: it says nothing about who
 * sent the words.
 *
 * @param content - A user message's raw text.
 */
export function chatMessageWords(content: string): string | null {
  FENCE_PATTERN.lastIndex = 0;
  const match = FENCE_PATTERN.exec(content);
  FENCE_PATTERN.lastIndex = 0;
  return match ? wordsOfFence(match[0]) : null;
}

/**
 * The words inside one complete fence, or null when it has no header to end.
 *
 * @param fence - One `--- BEGIN … ---` to `--- END … ---` block.
 */
function wordsOfFence(fence: string): string | null {
  const lines = fence.split('\n').slice(1, -1);
  const kind = lines.findIndex((line) => line.startsWith('Kind: '));
  if (kind === -1) return null;
  return lines
    .slice(kind + 1)
    .join('\n')
    .trim();
}

/** The line before every chat-message fence, telling the model whose words follow. */
export const CHAT_MESSAGE_LEAD =
  'This message is from another chat, not from the person you are talking with.';

/**
 * A message as a person reads it: every chat-message fence replaced by its
 * words, and the line that leads each one removed (DOR-3060). The envelope is
 * for the model; queues, transcripts, notifications and search show this.
 * A message with no fence comes back unchanged.
 *
 * @param content - A user message's raw text.
 */
export function displayTextOf(content: string): string {
  if (chatMessageFenceNonces(content).length === 0) return content;
  return content
    .replace(FENCE_PATTERN, (fence) => wordsOfFence(fence) ?? '')
    .split('\n')
    .filter((line) => line.trim() !== CHAT_MESSAGE_LEAD)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
