/**
 * Resolve who a message is from, for the message list's identity gutter.
 *
 * @module features/chat/lib/resolve-message-author
 */
import { runtimeDisplayName } from '@dorkos/shared/agent-runtime';
import type { PromptSource } from '@dorkos/shared/chat-messages';
import type { ChatMessage, MessageAuthor } from '@/layers/shared/model';
import { resolveAgentVisual } from '@/layers/shared/lib';
import { wakeFromLine } from '@/layers/entities/session';
import { isUnstampedChatMessage, UNKNOWN_CHAT_SENDER } from './unstamped-chat-message';

/** Name for the human participant when the caller supplies none. */
const DEFAULT_HUMAN_NAME = 'You';

/** Identity key for the local human. There is one human today (multi-human identity is a later phase). */
const HUMAN_AUTHOR_ID = 'human';

/** Identity for messages the system emits rather than a participant. */
const SYSTEM_AUTHOR_ID = 'system';
const SYSTEM_AUTHOR_NAME = 'System';

/**
 * Last-resort assistant identity, used only when the caller knows neither an
 * agent nor a runtime. Plain but honest — and never the bare "Assistant" the
 * old role-only list rendered.
 */
const UNKNOWN_AGENT_ID = 'agent';
const UNKNOWN_AGENT_NAME = 'Agent';

/**
 * Prefix for another chat's agent, keeping a message it sent in a group of its
 * own even when it is the same agent this chat runs.
 */
const CHAT_SENDER_ID_PREFIX = 'chat-sender:';

/**
 * Prefix for a room member who posted the message a room turn answered, keeping
 * each member in a group of their own (DOR-2113).
 */
const ROOM_AUTHOR_ID_PREFIX = 'room-author:';

/** Name for a room post whose author the room no longer has. */
const UNKNOWN_ROOM_AUTHOR_NAME = 'Room member';

/** Prefix for a message's source, keeping each source in a group of its own (DOR-3019). */
const PROMPT_SOURCE_ID_PREFIX = 'prompt-source:';

/** Prefix for runtime-brand identity keys, keeping them distinct from agent ids. */
const RUNTIME_AUTHOR_ID_PREFIX = 'runtime:';

/**
 * The agent behind a session's assistant turns, when the session's directory
 * maps to a registered agent. Structural on purpose: the caller resolves it
 * (from the agents query plus the shared agent-visual resolver) and hands over
 * plain data, so this module stays free of entity and hook dependencies.
 */
export interface MessageAuthorAgent {
  /** Agent id — becomes the author's identity key, so each agent groups separately. */
  id: string;
  /** Human-readable agent name. */
  displayName: string;
  /** Emoji glyph for the avatar. */
  emoji?: string;
  /** CSS color for the avatar background. */
  color?: string;
  /** The agent's photo, when it has one. No production source fills this today. */
  imageUrl?: string;
  /** The stored nickname its Block Buddy is drawn from (DOR-3065). */
  nickname?: string;
}

/**
 * Everything {@link resolveMessageAuthor} needs, resolved by the caller.
 *
 * Deliberately plain data: the resolver never fetches, reads a store, or calls
 * a hook, so it is trivially testable and a later phase can swap where these
 * values come from without touching a UI component.
 */
export interface MessageAuthorContext {
  /** The session's agent, or null/undefined for an ad-hoc project session. */
  agent?: MessageAuthorAgent | null;
  /** Runtime type of the session (e.g. `'claude-code'`), used as the brand fallback. */
  runtime?: string | null;
  /** What to call the human. Defaults to "You". */
  humanName?: string | null;
  /**
   * The face of an agent that sent a message from another chat, when the caller
   * knows it; else its seeded face. Optional: a seeded face is right for every
   * agent that never chose one.
   */
  senderAgent?: (sender: {
    agentId?: string;
    chatId: string;
  }) => { emoji: string; color: string; nickname?: string } | null;
}

/**
 * Whether a message is the system speaking rather than a participant.
 *
 * Local command output (`/context`, `/usage`, …) and compaction markers ride a
 * `user`-role message but are not something the human said.
 */
function isSystemMessage(message: ChatMessage): boolean {
  return message.messageType === 'local_command_output' || message.messageType === 'compaction';
}

/**
 * Resolve a message's author identity.
 *
 * Pure. Resolution order (spec `multi-participant-message-list`, D3): system
 * messages first, then the human, then the assistant — agent identity when the
 * session has one, otherwise the runtime's brand (Claude / Codex / OpenCode).
 * It never returns a bare "Assistant".
 *
 * @param message - The message being rendered.
 * @param ctx - Caller-resolved identity for this session.
 */
export function resolveMessageAuthor(
  message: ChatMessage,
  ctx: MessageAuthorContext
): MessageAuthor {
  if (isSystemMessage(message) || message._chatStop || message._wakeEnded) {
    return { kind: 'system', id: SYSTEM_AUTHOR_ID, displayName: SYSTEM_AUTHOR_NAME };
  }

  // Words another chat sent (spec `spin-off-chats` §2): the sending agent, as
  // the server stamped it — never "You", and never the agent this chat runs.
  const sender = message.role === 'user' ? message.chatMessages?.[0]?.from : undefined;
  if (sender) {
    const key = sender.agentId ?? sender.chatId;
    const visual = ctx.senderAgent?.(sender) ?? resolveAgentVisual({ id: key });
    return {
      kind: 'agent',
      id: `${CHAT_SENDER_ID_PREFIX}${key}`,
      displayName: sender.agentName,
      emoji: visual.emoji,
      color: visual.color,
      nickname: visual.nickname,
    };
  }

  // Another chat's words whose sender is no longer on record: still never
  // "You" (DOR-3060). The body shows them as "Another chat" too.
  if (message.role === 'user' && isUnstampedChatMessage(message)) {
    const visual = resolveAgentVisual({ id: UNKNOWN_CHAT_SENDER });
    return {
      kind: 'agent',
      id: `${CHAT_SENDER_ID_PREFIX}${UNKNOWN_CHAT_SENDER}`,
      displayName: UNKNOWN_CHAT_SENDER,
      emoji: visual.emoji,
      color: visual.color,
    };
  }

  // A room post that opened a turn in a room-attached chat (DOR-2113): whoever
  // the room says posted it. Only the person's own room posts read as theirs.
  const roomPost = message.role === 'user' ? message.roomMessage : undefined;
  if (roomPost && !roomPost.author?.you) return roomAuthor(roomPost, ctx);

  // Words nobody in this chat typed: a schedule, a heartbeat, or something that
  // reached in over Relay (DOR-3019). Never "You".
  const source = message.role === 'user' ? message.promptSource : undefined;
  if (source) {
    const displayName = promptSourceName(source);
    return {
      kind: source.kind === 'channel' ? 'human' : 'system',
      id: `${PROMPT_SOURCE_ID_PREFIX}${source.kind}:${source.label ?? ''}`,
      displayName,
    };
  }

  if (message.role === 'user') {
    return {
      kind: 'human',
      id: HUMAN_AUTHOR_ID,
      displayName: ctx.humanName?.trim() || DEFAULT_HUMAN_NAME,
      isSelf: true,
    };
  }

  if (ctx.agent) {
    const { id, displayName, emoji, color, imageUrl, nickname } = ctx.agent;
    return { kind: 'agent', id, displayName, emoji, color, imageUrl, nickname };
  }

  const runtime = ctx.runtime?.trim();
  if (runtime) {
    return {
      kind: 'agent',
      id: `${RUNTIME_AUTHOR_ID_PREFIX}${runtime}`,
      displayName: runtimeDisplayName(runtime),
      runtime,
    };
  }

  return { kind: 'agent', id: UNKNOWN_AGENT_ID, displayName: UNKNOWN_AGENT_NAME };
}

/**
 * What to call a message's source on its author line.
 *
 * @param source - The server's stamp.
 */
function promptSourceName(source: PromptSource): string {
  switch (source.kind) {
    case 'heartbeat':
      return 'Heartbeat';
    case 'schedule':
      return source.label ? `Schedule: ${source.label}` : 'Schedule';
    case 'agent':
      return source.label ?? 'Another agent';
    case 'channel':
      return source.label ?? 'Connection';
    case 'external':
      return source.label ?? 'Outside DorkOS';
    // A watcher's wake, matched by its fence's nonce (spec `one-wake-and-watchers` §8.4).
    case 'wake':
      return wakeFromLine(source.label ?? 'an app');
  }
}

/**
 * The identity of a room member who posted the message a room turn answered.
 *
 * @param post - The server's stamp. Its author is absent when the room no
 *   longer has the entry.
 * @param ctx - Caller-resolved identity, for an agent's face by its Mesh id.
 */
function roomAuthor(
  post: NonNullable<ChatMessage['roomMessage']>,
  ctx: MessageAuthorContext
): MessageAuthor {
  const { author } = post;
  if (!author) {
    // Keyed by the entry, so two lost authors never share one header.
    return {
      kind: 'human',
      id: `${ROOM_AUTHOR_ID_PREFIX}entry:${post.entryId}`,
      displayName: UNKNOWN_ROOM_AUTHOR_NAME,
    };
  }
  const id = `${ROOM_AUTHOR_ID_PREFIX}${author.id}`;
  if (author.kind === 'agent') {
    // Keyed by the agent's Mesh id, as a chat sender's face is, so the agent
    // wears the face the rest of the app draws it with.
    const key = author.agentId ?? author.id;
    const face =
      ctx.senderAgent?.({ agentId: key, chatId: key }) ??
      resolveAgentVisual({
        id: key,
        ...(author.emoji ? { icon: author.emoji } : {}),
        ...(author.color ? { color: author.color } : {}),
      });
    return { kind: 'agent', id, displayName: author.displayName, ...face };
  }
  return { kind: author.kind, id, displayName: author.displayName };
}
