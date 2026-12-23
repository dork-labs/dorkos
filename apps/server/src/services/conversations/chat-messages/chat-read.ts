/**
 * `chat_read` (spec `spin-off-chats` §1): one chat reading another's state and
 * messages, so no agent ever reads a transcript file.
 *
 * Pure over its dependencies: the history comes in already stamped (a message
 * another chat sent reads as `{ from, kind, text }`, never as the raw fence),
 * the access rule and the search are injected, and the only write is the
 * per-reader cursor `since: 'last-read'` reads.
 *
 * @module services/conversations/chat-messages/chat-read
 */
import type { ChatState, ChatMessageKind, ChatMessageSender } from '@dorkos/shared/chat-messages';
import type { HistoryMessage } from '@dorkos/shared/types';
import { dorkReferenceOrNull } from '@dorkos/shared/dork-ref';
import { chatRefMarkdownLink } from '@dorkos/shared/session-link';
import { sanitizeIdentity } from '@dorkos/shared/untrusted-text';
import { defuseUntrustedText } from '../../core/untrusted-text/untrusted-fence.js';
import type { ChatCaller } from './chat-message-service.js';
import { ChatMessageError } from './chat-message-service.js';
import type { ChatMessageStore } from './chat-message-store.js';
import { yourMessagesTo, type YourMessage } from './chat-queue-standing.js';
import type { SessionStatus } from '@dorkos/shared/session-stream';

/** The default number of messages a read returns. */
export const CHAT_READ_DEFAULT_LAST = 10;
/** The most messages one read returns. */
export const CHAT_READ_MAX_LAST = 100;
/** The default size budget of one read, in characters. */
export const CHAT_READ_DEFAULT_MAX_CHARS = 8_000;
/** The smallest budget a caller may ask for. */
export const CHAT_READ_MIN_MAX_CHARS = 500;
/** The largest budget a caller may ask for. */
export const CHAT_READ_MAX_MAX_CHARS = 100_000;

export type { ChatState } from '@dorkos/shared/chat-messages';

/** What `chat_read` takes. */
export interface ChatReadInput {
  /** The chat to read. */
  chat: string;
  /** `'last-read'` (default), a message id, or an ISO time. */
  since?: string;
  /** The newest n messages (default 10, max 100). */
  last?: number;
  /** What to include. */
  include?: 'text' | 'tools' | 'status';
  /** A size budget, in characters. */
  maxChars?: number;
  /** Only messages matching these words. */
  query?: string;
  /** Continue a trimmed read: the `cursor` a cut read returned. */
  cursor?: string;
}

/** One message as a reader sees it. */
export interface ChatReadMessage {
  /** The message's id in the chat. */
  id: string;
  /** Who said it: the person, the chat's own agent, another chat, or a room member. */
  from: 'person' | 'agent' | 'chat' | 'room';
  /** When the message carries words another chat sent: who sent them. */
  sender?: ChatMessageSender;
  /** When a room post opened the turn (DOR-2113): the room, and who posted it. */
  room?: { id: string; name?: string; author?: string };
  /** When another chat sent it: what kind. */
  kind?: ChatMessageKind;
  /** When it was said (ISO 8601), when the chat recorded it. */
  at?: string;
  /** The words. */
  text: string;
  /** With `include: 'tools'`: one line per tool call. */
  tools?: string[];
  /** True when the words were cut at the size budget; `cursor` continues them. */
  trimmed?: true;
}

/** What `chat_read` answers. */
export interface ChatReadResult {
  /** The chat. */
  chat: {
    id: string;
    title: string | null;
    /** A markdown link that opens the chat, to use instead of its id. */
    link: string;
    /** Its `dork:chat:` reference, for a `/r/` link, or null when the id cannot be one. */
    ref: string | null;
    agent: string | null;
    state: ChatState;
    /** Why the spin-off never opened its first turn, when its deadline passed. */
    startupFailure?: string;
  };
  /** The messages, oldest first. */
  messages: ChatReadMessage[];
  /** True when more messages were left out by `last` or the size budget. */
  more: boolean;
  /** Where to continue a read the size budget cut. */
  cursor?: string;
  /**
   * The caller's own newest messages to this chat and where each stands, so a
   * sender can tell waiting from delivered from lost (DOR-2994). Absent when it
   * sent none.
   */
  yourMessages?: YourMessage[];
}

/** What a reader is told about a chat with a live projector. */
export interface LiveChatStatus {
  /** The projector's status. */
  status: SessionStatus;
  /** Whether a prompt there waits on someone. */
  needsYou: boolean;
  /**
   * Queued messages that have not started a turn yet. A chat whose turn ended
   * with some still waiting is not done: they can wait hours on its background
   * work, and a reader told "done" all that time may stop it.
   */
  waiting?: number;
}

/** What `chat_read` needs. */
export interface ChatReadDeps {
  /** The store, for read cursors. */
  store: ChatMessageStore;
  /** Whether the calling chat may read the target. */
  mayRead: (caller: ChatCaller, target: string) => Promise<boolean>;
  /**
   * Whether the calling chat may learn the target's title: the reader rule
   * alone (spec `audit-trail` §3.4), so sending to a person's own chat never
   * hands back what it is called.
   */
  maySeeTitle: (caller: ChatCaller, target: string) => Promise<boolean>;
  /** The chat's history, stamped. */
  history: (sessionId: string) => Promise<HistoryMessage[]>;
  /** The chat's status, when a live projector holds one. */
  status: (sessionId: string) => LiveChatStatus | null;
  /** The reason a spin-off missed its first-turn deadline, if any. */
  startupFailure?: (sessionId: string) => string | null;
  /** The chat's title and agent name. */
  describe: (sessionId: string) => Promise<{ title: string | null; agent: string | null }>;
  /** Message ids in the chat matching the words, best first. */
  search: (sessionId: string, query: string, limit: number) => Promise<string[]>;
  /**
   * The id the chat answers under now, following a re-key from an older one,
   * so the link handed back names the chat as it is called today. Absent, the
   * link uses the id as asked.
   */
  currentId?: (sessionId: string) => string;
}

/**
 * Read where a chat is, in the words a reader needs.
 *
 * @param live - The chat's live status, or null when no live projector holds it.
 */
export function chatStateOf(live: LiveChatStatus | null): ChatState {
  if (!live) return 'idle';
  if (live.needsYou) return 'needs-you';
  const { lifecycle, limit } = live.status;
  if (lifecycle === 'streaming') return 'running';
  // A usage limit holds it: the turn stopped at the limit and waits for a
  // reset or a carry-over.
  if (limit) return 'paused-at-limit';
  if (lifecycle === 'blocked') return 'needs-you';
  if (lifecycle === 'error') return 'failed';
  if (lifecycle === 'interrupted') return 'stopped';
  // Messages still waiting will start turns of their own: the chat has work
  // left, so it is not done, even while they wait hours on background work.
  if ((live.waiting ?? 0) > 0) return 'running';
  return 'done';
}

/** One tool call, in one short line. */
function toolLine(call: NonNullable<HistoryMessage['toolCalls']>[number]): string {
  const input = typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? '');
  const short = input.length > 120 ? `${input.slice(0, 117)}…` : input;
  return `${call.toolName}(${short})`;
}

/** The messages one history message reads as. */
function readMessages(message: HistoryMessage, include: 'text' | 'tools'): ChatReadMessage[] {
  const at = message.timestamp ? { at: message.timestamp } : {};
  if (message.role === 'user') {
    if (message.chatMessages && message.chatMessages.length > 0) {
      return message.chatMessages.map((stamp) => ({
        id: message.id,
        from: 'chat' as const,
        sender: stamp.from,
        kind: stamp.kind,
        ...at,
        // Another chat's words: defused like a room post's.
        text: defuseUntrustedText(stamp.text),
      }));
    }
    const post = message.roomMessage;
    if (post && !post.author?.you) {
      // Labels a member chose, sanitized like every label a tool hands back.
      const name = post.roomLabel ? sanitizeIdentity(post.roomLabel) : undefined;
      const author = post.author ? sanitizeIdentity(post.author.displayName) : undefined;
      const room = {
        id: post.roomId,
        ...(name ? { name } : {}),
        ...(author ? { author } : {}),
      };
      // Another member's words, handed to a model: defused the way the room
      // context defuses them, so a read cannot carry what the turn could not.
      const text = defuseUntrustedText(message.content);
      return [{ id: message.id, from: 'room', room, ...at, text }];
    }
    return [{ id: message.id, from: 'person', ...at, text: message.content }];
  }
  const tools =
    include === 'tools' && message.toolCalls && message.toolCalls.length > 0
      ? { tools: message.toolCalls.map(toolLine) }
      : {};
  if (message.content.trim() === '' && !('tools' in tools)) return [];
  return [{ id: message.id, from: 'agent', ...at, text: message.content, ...tools }];
}

/**
 * A cut read's place: the message, which of its parts (a user message carrying
 * several chat messages reads as several), and how far into that part.
 */
interface ReadCursor {
  id: string;
  part: number;
  offset: number;
}

/** Write a {@link ReadCursor} as `<messageId>:<part>:<offset>`. */
function formatReadCursor(id: string, part: number, offset: number): string {
  return `${id}:${part}:${offset}`;
}

/** Read a cursor {@link formatReadCursor} wrote, or null when it is not one. */
function parseReadCursor(cursor: string): ReadCursor | null {
  const match = /^(.+):(\d+):(\d+)$/u.exec(cursor);
  if (!match) return null;
  return { id: match[1]!, part: Number(match[2]), offset: Number(match[3]) };
}

/** The size a message costs against the budget. */
function costOf(message: ChatReadMessage): number {
  return message.text.length + (message.tools?.reduce((n, t) => n + t.length + 1, 0) ?? 0);
}

/**
 * Read a chat for another chat.
 *
 * @param deps - What it needs.
 * @param caller - The calling chat.
 * @param input - What to read.
 * @throws ChatMessageError when the caller may not read it.
 */
export async function readChat(
  deps: ChatReadDeps,
  caller: ChatCaller,
  input: ChatReadInput
): Promise<ChatReadResult> {
  if (!(await deps.mayRead(caller, input.chat))) {
    throw new ChatMessageError(
      'NOT_READABLE',
      'You can read your own chat, the chat that started you, chats you started, and chats you ' +
        'have messaged or that messaged you. Ask that chat with chat_send instead.'
    );
  }
  const described = await deps.describe(input.chat);
  const startupFailure = deps.startupFailure?.(input.chat);
  const linkId = deps.currentId?.(input.chat) ?? input.chat;
  const chat: ChatReadResult['chat'] = {
    id: input.chat,
    title: described.title,
    link: chatRefMarkdownLink(linkId, described.title),
    ref: dorkReferenceOrNull('chat', linkId),
    agent: described.agent,
    state: startupFailure ? 'never-started' : chatStateOf(deps.status(input.chat)),
    ...(startupFailure ? { startupFailure } : {}),
  };
  const sent = yourMessagesTo(deps.store, caller.sessionId, input.chat);
  const yours = sent.length > 0 ? { yourMessages: sent } : {};
  const include = input.include ?? 'text';
  if (include === 'status') return { chat, messages: [], more: false, ...yours };

  const history = await deps.history(input.chat);
  const cursorAt = input.cursor !== undefined ? parseReadCursor(input.cursor) : null;
  if (input.cursor !== undefined && cursorAt === null) {
    throw new ChatMessageError('INVALID_INPUT', 'That cursor is not one chat_read gave out.');
  }
  let selected = history;
  const moveCursor = input.query === undefined;

  if (input.query !== undefined) {
    const ids = new Set(await deps.search(input.chat, input.query, CHAT_READ_MAX_LAST));
    selected = history.filter((m) => ids.has(m.id));
  } else if (cursorAt !== null) {
    const index = history.findIndex((m) => m.id === cursorAt.id);
    if (index < 0) {
      throw new ChatMessageError(
        'NOT_FOUND',
        'That cursor names a message this chat no longer has. Read again without it.'
      );
    }
    selected = history.slice(index);
  } else {
    const since = input.since ?? 'last-read';
    const afterId =
      since === 'last-read' ? deps.store.readCursor(caller.sessionId, input.chat) : since;
    const byTime =
      since !== 'last-read' &&
      !Number.isNaN(Date.parse(since)) &&
      !history.some((m) => m.id === since);
    if (byTime) {
      const t = Date.parse(since);
      selected = history.filter((m) => m.timestamp !== undefined && Date.parse(m.timestamp) > t);
    } else if (afterId !== undefined) {
      const index = history.findIndex((m) => m.id === afterId);
      if (index >= 0) selected = history.slice(index + 1);
      else if (since !== 'last-read') {
        throw new ChatMessageError(
          'NOT_FOUND',
          'since must be "last-read", a message id from this chat, or an ISO time.'
        );
      }
    }
  }

  const last = Math.min(Math.max(1, input.last ?? CHAT_READ_DEFAULT_LAST), CHAT_READ_MAX_LAST);
  let more = false;
  // `last` reads the newest n; with nothing else narrowing it the read is the
  // newest n of everything after the cursor.
  if (input.cursor === undefined && selected.length > last) {
    selected = selected.slice(-last);
    more = true;
  }

  const budget = Math.min(
    Math.max(input.maxChars ?? CHAT_READ_DEFAULT_MAX_CHARS, CHAT_READ_MIN_MAX_CHARS),
    CHAT_READ_MAX_MAX_CHARS
  );
  const messages: ChatReadMessage[] = [];
  let used = 0;
  let cursor: string | undefined;
  let lastWholeId: string | undefined;
  outer: for (const [i, history] of selected.entries()) {
    const parts = readMessages(history, include);
    // A continued read starts at the part, and the place in it, the cut read
    // stopped at: one user message can carry several chat messages, and each
    // is its own part.
    const resume = i === 0 && cursorAt !== null ? cursorAt : null;
    for (const [p, part] of parts.entries()) {
      if (resume && p < resume.part) continue;
      const already = resume && p === resume.part ? resume.offset : 0;
      const piece = already > 0 ? { ...part, text: part.text.slice(already) } : part;
      const cost = costOf(piece);
      if (used + cost <= budget) {
        messages.push(piece);
        used += cost;
        continue;
      }
      const room = budget - used;
      const taken = room > 0 ? Math.min(room, piece.text.length) : 0;
      if (taken > 0) {
        // A cut message keeps its words only: its tool lines would overrun the budget.
        const { tools: _tools, ...words } = piece;
        messages.push({ ...words, text: piece.text.slice(0, taken), trimmed: true });
      }
      cursor = formatReadCursor(history.id, p, already + taken);
      more = true;
      break outer;
    }
    lastWholeId = history.id;
  }

  if (moveCursor && lastWholeId !== undefined) {
    deps.store.setReadCursor(caller.sessionId, input.chat, lastWholeId);
  }
  return { chat, messages, more, ...(cursor ? { cursor } : {}), ...yours };
}
