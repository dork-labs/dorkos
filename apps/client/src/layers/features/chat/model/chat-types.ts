import type { TaskUpdateEvent } from '@dorkos/shared/types';

// Core chat types live in the shared layer (used by both entities and features).
// Re-exported here for backward compatibility — all existing imports continue to work.
export type {
  ChatMessage,
  HookState,
  GroupPosition,
  MessageGrouping,
  ToolCallState,
  TransportErrorInfo,
  ChatStatus,
  SystemStatusState,
  OperationProgressState,
} from '@/layers/shared/model/chat-message-types';

export interface ChatSessionOptions {
  /** Transform message content before sending to server (e.g., prepend context) */
  transformContent?: (
    content: string,
    commandFiles?: (filenames: string[], accepted: () => void) => void
  ) => string | Promise<string>;
  /** Called when a task_update event is received during streaming */
  onTaskEvent?: (event: TaskUpdateEvent) => void;
  /** Called when the SDK assigns a different session ID (e.g., first message in a new session) */
  onSessionIdChange?: (newSessionId: string) => void;
  /**
   * Called when a brand-new session's client UUID resolves to its SDK-canonical
   * id after the trigger POST (create-on-first-message). REPLACES the URL in
   * place (no history push) so the optimistic UUID is silently superseded.
   *
   * `fromSessionId` is the chat being renamed. The call arrives late — after a
   * POST resolves or a rekey is announced — and by then the person may be on
   * another tab or another chat, so the handler must rename only while that
   * chat is still on screen (DOR-4622).
   */
  onSessionIdChangeReplace?: (canonicalSessionId: string, fromSessionId: string) => void;
  /** Called when streaming completes after 3+ seconds (for notification sound) */
  onStreamingDone?: () => void;
  /**
   * Runtime selected at launch (the `?runtime=` search param). Sent as the
   * `runtime` hint on the session-creating first message ONLY — the server's
   * `persistSessionRuntime` is first-write-wins, so later sends never carry it.
   * Absent means the server resolves the runtime (agent manifest, then default).
   */
  launchRuntime?: string;
  /**
   * Exact registered agent path for the session-creating message. Omitted for
   * ordinary working directories that do not belong to a registered agent.
   */
  agentPath?: string;
  /** Whether the registered-agent lookup is still pending for the selected directory. */
  agentLookupPending?: boolean;
  /** Whether the registered-agent lookup failed for the selected directory. */
  agentLookupFailed?: boolean;
  /**
   * Navigation for the `/clear` command intent (DOR-109): open a fresh session in
   * the same project, linked back to `fromSessionId`. Injected by the host (which
   * owns the router) so the session orchestrator stays router-free.
   */
  startFreshSession?: (fromSessionId: string | null) => void;
  /**
   * The active runtime's `compact` support + display label (DOR-109). Injected by
   * the host so the funnel gates the runtime-fulfilled `/compact` intent without
   * resolving the session's runtime itself. Absent means compact is not
   * recognized (its tokens fall through unchanged).
   */
  compactIntent?: { supported: boolean; runtimeLabel: string };
  /**
   * Background to attach to a turn, asked for on every send (BC-48).
   *
   * Called once per send and expected to answer at most once per conversation —
   * Ask DorkBot's hidden preamble rides the FIRST turn and nothing after it. The
   * "at most once" latch lives in the provider (`useDorkBotSeed`), not here, so
   * the send path has no state to keep and cannot forget to.
   */
  takeSeedContext?: () => string | undefined;
}
