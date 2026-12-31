/**
 * Core chat message types shared across FSD layers.
 *
 * These types are used by both the entity layer (session-chat-store) and the
 * feature layer (chat). They live in shared/ to avoid FSD layer violations.
 *
 * @module shared/model/chat-message-types
 */
import type { EndedWatch } from '@dorkos/shared/wake-schemas';
import type {
  ChatMessageStamp,
  ChatStopNotice,
  PromptSource,
  RoomMessageStamp,
} from '@dorkos/shared/chat-messages';
import type {
  AlwaysAllowScope,
  AlwaysAllowBreadth,
  QuestionItem,
  MessagePart,
  HookPart,
  CompactMetadata,
  MessageType,
  OperationKind,
} from '@dorkos/shared/types';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: ToolCallState[];
  parts: MessagePart[];
  timestamp: string;
  messageType?: MessageType;
  /** Compaction metadata — present on `compaction` messages when the transcript records the boundary. */
  compactMetadata?: CompactMetadata;
  commandName?: string;
  commandArgs?: string;
  /**
   * Messages another chat sent, when this user message carried them (spec
   * `spin-off-chats` §2). Stamped by the server; the row draws the sender from
   * here and never from the text.
   */
  chatMessages?: ChatMessageStamp[];
  /**
   * The room post this user message carried into a room-attached chat
   * (DOR-2113). Filled in by the server; the row draws its author from here,
   * never "You" unless the room says the person wrote it.
   */
  roomMessage?: RoomMessageStamp;
  /**
   * Where this user message came from, when no person in this chat typed it
   * (DOR-3019). Filled in by the server; the row draws the source from here,
   * never "You".
   */
  promptSource?: PromptSource;
  /** @internal Client-only tag for streaming messages awaiting server ID reconciliation. */
  _streaming?: boolean;
  /**
   * @internal Client-only tag for a STAGED-context note (spec
   * `persistent-session-runtime` §2.5). A person added this for the agent to use
   * next without cutting into the running turn, so it renders as a quiet
   * transcript entry — visibly not a turn — rather than a message bubble.
   */
  _stagedContext?: boolean;
  /**
   * @internal Client-only: this row is a "Stopped by <agent> · <chat>" line,
   * placed in the transcript where another chat stopped this one (spec
   * `spin-off-chats` §6). Never a message anybody wrote.
   */
  _chatStop?: ChatStopNotice;
  /**
   * @internal Client-only: this row is the quiet line a watch leaves where it
   * ended (spec `one-wake-and-watchers` §8.4). Never a message anybody wrote.
   */
  _wakeEnded?: EndedWatch;
  /**
   * @internal Client-only: this message reached the chat's Direct chat log
   * without being a turn of this session (rule S12): a ping the agent sent from
   * another chat, drawn where it landed. The room entry it came from.
   */
  _directNote?: { roomId: string; entryId: string; seq: number };
  /**
   * @internal Client-only: this note is a to-do's card DorkOS posted in the Direct chat
   * (DOR-3088). Drawn from the to-do itself, never from the entry's text.
   */
  _todoCard?: { todoId: string };
}

/** Client-side view of a single hook execution attached to a tool call. */
export type HookState = HookPart;

/**
 * Who a message is from, as the message list renders it.
 *
 * A client-derived view-model, NOT a wire-schema field (spec
 * `multi-participant-message-list`, D2): `ChatMessage` stays unchanged and a
 * pure resolver computes this from the message plus the session's agent and
 * runtime. The type is the seam — a later phase can move the source to the
 * server without touching a UI component.
 */
export interface MessageAuthor {
  /** Which kind of participant spoke: a person, an agent, or the system itself. */
  kind: 'human' | 'agent' | 'system';
  /** Stable identity key — drives grouping and avatar color. */
  id: string;
  /** Name shown in the group header. Never a bare "Assistant". */
  displayName: string;
  /** Emoji glyph for the avatar, when the identity has one. */
  emoji?: string;
  /** CSS color string for the avatar background. */
  color?: string;
  /**
   * The identity's photo, when it has one — the face the avatar prefers over
   * the emoji. Carried as the resolver received it; nothing here builds a URL.
   */
  imageUrl?: string;
  /** Agents only: the stored nickname its Block Buddy is drawn from (DOR-3065). */
  nickname?: string;
  /** Runtime brand key, when the identity falls back to a runtime. */
  runtime?: string;
  /**
   * True when this identity is posting from outside this machine — a bridged
   * chat platform rather than a person or agent local to this install.
   * Falsy — present and `false`, or absent — for `agent`/`system`, which are
   * always local; never `true` for either.
   */
  isExternal?: boolean;
  /**
   * True when this is an agent that is no longer on the team — unregistered,
   * with its messages kept (DOR-2095). The header says so beside the name.
   */
  retired?: boolean;
  /**
   * True when this is the person reading, so the author line can add a muted
   * "(you)" after their name (FB-38/55). Set by the resolver; a room passes it
   * to `Message.Author` from its own viewer id instead.
   */
  isSelf?: boolean;
}

export type GroupPosition = 'only' | 'first' | 'middle' | 'last';

/** Where a message sits inside its author group — the list's vertical rhythm. */
export interface MessageGrouping {
  position: GroupPosition;
}

export interface ToolCallState {
  toolCallId: string;
  toolName: string;
  input: string;
  result?: string;
  /** Intermediate output from tool_progress events (cleared when result arrives) */
  progressOutput?: string;
  status: 'pending' | 'running' | 'complete' | 'error';
  /** Set when this tool call requires interactive UI (approval or question) */
  interactiveType?: 'approval' | 'question';
  /** Question data when interactiveType is 'question' */
  questions?: QuestionItem[];
  /** Submitted answers (present when restored from history) */
  answers?: Record<string, string>;
  /** Approval timeout duration in milliseconds (present for approval-type tool calls) */
  timeoutMs?: number;
  /** Server timestamp (ms since epoch) when the approval timer started — for drift-free countdown */
  approvalStartedAt?: number;
  /**
   * Server-authoritative ms left before auto-deny. When set, the card's
   * deadline is `Date.now() + approvalRemainingMs`, so a card recovered after a
   * reconnect resumes where the clock actually is instead of restarting.
   */
  approvalRemainingMs?: number;
  /**
   * True once the server reports this prompt as PARKED: nobody answered inside
   * the budget, so `approvalRemainingMs` runs to the four-hour ceiling rather
   * than to the `timeoutMs` beside it (spec `ask-parks-on-timeout`). Carried
   * from the part, which carries it from the pending-interaction DTO.
   */
  approvalParked?: boolean;
  /** SDK-provided full permission prompt sentence */
  approvalTitle?: string;
  /** SDK-provided short noun phrase for the tool action */
  approvalDisplayName?: string;
  /** SDK-provided human-readable subtitle */
  approvalDescription?: string;
  /** File path that triggered the permission request */
  approvalBlockedPath?: string;
  /** True when the runtime received the call's arguments. */
  approvalInputComplete?: boolean;
  /** Why this permission request was triggered */
  approvalDecisionReason?: string;
  /** Server-derived display code for this exact approval request. */
  approvalRequestCode?: string;
  /** Whether "Always Allow" permission updates are available */
  approvalHasSuggestions?: boolean;
  /**
   * How far an accepted "Always Allow" reaches — the word the button wears, so
   * the click is informed (DOR-1462). Absent when the runtime offers no
   * suggestions, or on a card recorded before the field existed; the button
   * then reads exactly as it always did.
   */
  approvalAlwaysAllowScope?: AlwaysAllowScope;
  /**
   * Whether "Always Allow" on an MCP tool covers the tool or its whole server;
   * with `server` the card asks which (DOR-4101).
   */
  approvalAlwaysAllowBreadth?: AlwaysAllowBreadth;
  /** What Always allow adds, one entry per change. */
  approvalAlwaysAllowAdds?: string[];
  /** Whether a program's key started this work, so each answer covers one call. */
  approvalStartedByProgram?: boolean;
  /** Hook executions attached to this tool call (pre-tool and post-tool hooks). */
  hooks?: HookState[];
  /** Timestamp (ms since epoch) when tool_call_start was received. */
  startedAt?: number;
  /** Timestamp (ms since epoch) when tool_result was received. */
  completedAt?: number;
}

/** Structured error information for transport-level failures. */
export interface TransportErrorInfo {
  /** Short heading shown in the error banner (e.g., "Can't reach DorkOS"). */
  heading: string;
  /** Human-readable detail message. */
  message: string;
  /** Whether the user can retry the same action. */
  retryable: boolean;
  /** The server's refusal code, when it sent one (e.g. `agent_paused`). */
  code?: string;
  /** With `agent_paused`: the paused agent's id, so the app can offer Resume. */
  agentId?: string;
}

export type ChatStatus = 'idle' | 'streaming' | 'error';

/**
 * Per-session system-status payload surfaced on the chat store — a transient
 * informational flash (e.g. a session hook running). `message` is the copy the
 * `system-message` rung renders. Operation lifecycle (compaction) is NOT here;
 * it rides {@link OperationProgressState}.
 */
export interface SystemStatusState {
  /** Human-readable body. Always set when the record is non-null. */
  message: string;
  /** Why the turn waits; `machine_full` and `claude_agents_full` are limits a person can raise (DOR-3441). */
  reason?: string;
}

/**
 * Per-session live operation-progress payload surfaced on the chat store — the
 * active phase of a named long-running operation (DOR-110), held only while the
 * operation is in progress (a `done`/`failed` phase clears it to `null`). Drives
 * the status strip's progress treatment: an indeterminate bar when
 * `determinate` is false, a `percent` bar when true.
 */
export interface OperationProgressState {
  /** Which operation is in progress (extensible union). */
  operation: OperationKind;
  /** Whether `percent` is meaningful; `false` → indeterminate bar. */
  determinate: boolean;
  /** Completion fraction 0–100, present only when `determinate` is true. */
  percent?: number;
  /** Optional operation label (e.g. "Compacting context…"). */
  message?: string;
}
