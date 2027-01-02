/**
 * Session entity — domain hooks for session lifecycle, ID routing, and directory state.
 *
 * @module entities/session
 */
export { useSessions, insertOptimisticSession, showRetryAccount } from './model/query/use-sessions';
export { useAgentSessions } from './model/query/use-agent-sessions';
export { switchAgentCwd } from './lib/switch-agent-cwd';
export {
  resolveSessionForCwd,
  cachedSessionForCwd,
  notifySessionLookupFailed,
  SESSION_LOOKUP_FAILED_MESSAGE,
} from './lib/resolve-session-for-cwd';
export type { ResolveSessionDeps, ResolvedSession } from './lib/resolve-session-for-cwd';
export { agentChatTarget, type AgentChatTargetOptions } from './lib/agent-chat-target';
export { beginSessionNavigation, watchSessionNavigation } from './lib/session-navigation-intent';
export type { AppLocation } from './lib/session-navigation-intent';
export type { SwitchAgentCwdStore, SwitchAgentCwdDeps } from './lib/switch-agent-cwd';
// Context-health — the one client source for context percent, thresholds, and severity.
export {
  CONTEXT_WARNING_PERCENT,
  CONTEXT_CRITICAL_PERCENT,
  CONTEXT_PROMOTE_PERCENT,
  CONTEXT_ACTION_PERCENT,
  contextSeverity,
  deriveContextPercent,
  resolveDisplayContextPercent,
} from './lib/context-health';
export type { ContextSeverity } from './lib/context-health';
export { deriveStatusBarValues } from './lib/derive-status-bar';
export { selectRenderedStatus } from './lib/select-rendered-status';
export { useSessionRenderedStatus } from './model/status/use-session-rendered-status';
export { sessionDisplayTitle, UNTITLED_SESSION_LABEL } from './lib/session-display-title';
// The sidebar row's out-of-usage rule, which the session header's account
// badge follows too so the two never disagree (spec `claude-account-ui` §6.3).
export { sessionLimitDisplay } from './lib/session-limit-text';
export type { SessionLimitDisplay } from './lib/session-limit-text';
export { useSessionRuntime } from './model/query/use-session-runtime';
export {
  useChatLinks,
  useContinueOnRuntime,
  useRuntimeMoveTargets,
} from './model/query/use-chat-links';
export { useSessionId, useStartNewSession } from './model/navigation/use-session-id';
export type { SetSessionIdOptions } from './model/navigation/use-session-id';
// The router's location read at the moment a late navigation would land, so
// one that resolves after the person moved on can stay quiet (DOR-4622).
export { useLiveLocation } from './model/navigation/use-live-location';
export { useRecordChatOpened } from './model/navigation/use-record-chat-opened';
// Two hooks, two questions. This one is the session's SETTINGS — its model,
// permission mode, effort, and any change still in flight. `useSessionChatStatus`
// below is whether the chat is idle, streaming or waiting.
export { useSessionStatus } from './model/settings/use-session-status';
export { getPendingSessionSettings } from './model/settings/pending-session-settings';
export type { SessionStatusData } from './model/settings/use-session-status';
// Query-key factory — the one place a session cache key is built, so a reader
// can never look in an entry no writer fills (DOR-482).
export { sessionKeys } from './api/query-keys';
// What a conversation nobody has written to yet WILL run at — the display twin
// of the server's seed, for the window in which no row exists to read (DOR-2103).
export { useSessionStartMode } from './model/settings/use-session-start-mode';
export { useSessionDetail, useSessionRow } from './model/query/use-session-detail';
// The store itself is published (tests reset it between cases); the per-session
// selector and its types stay slice-private — `useSessionStatus` is the only
// legitimate reader of a pending change.
export { useSessionSettingsOverridesStore } from './model/settings/session-settings-overrides';
export { useDefaultCwd } from './model/navigation/use-default-cwd';
export { useDirectoryState } from './model/navigation/use-directory-state';

export type { SetDirOptions } from './model/navigation/use-directory-state';
export { useModels, modelsQueryOptions } from './model/query/use-models';
export { useSubagents } from './model/query/use-subagents';
export { useSessionSearch } from './model/navigation/use-session-search';
export { useSessionScopedCwd } from './model/navigation/use-session-scoped-cwd';
export type { SessionScopedCwd } from './model/navigation/use-session-scoped-cwd';
export {
  useSessionChatStore,
  useSessionChatState,
  useSessionMessages,
  useSessionChatStatus,
  useHasConfirmedAuto,
  useHasDismissedDefaultStopOffer,
  useReadOnlyHintProgress,
  useModeBeforePlan,
  DEFAULT_SESSION_STATE,
} from './model/stream/session-chat-store';
export type { SessionState } from './model/stream/session-chat-store';
// Session-stream infrastructure (spec chat-stream-reconnection, Phase 3).
export {
  useSessionStreamStore,
  useSessionStreamState,
  useSessionStreamStatus,
  useSessionUsageArrivedAt,
  useSessionStreamLifecycle,
  useSessionSteerable,
  useSessionAwaitingDecision,
  useSessionStreamConnection,
  useSessionLastEventSeq,
  useSessionLastEventAt,
  useSessionSnapshotCursor,
  useSessionTriggerPending,
  useSessionInProgressTurn,
  DEFAULT_SESSION_STREAM_STATE,
} from './model/stream/session-stream-store';
export {
  useSessionQueue,
  useChatActivityVersion,
  useSessionQueueOutcomes,
} from './model/stream/use-session-queue';
export type { SessionStreamState } from './model/stream/session-stream-store';
export { useSessionWorkLeft, workLeftLineId } from './model/stream/use-session-work-left';
export { useSessionRuntimeTurn } from './model/stream/use-session-runtime-turn';
export {
  useSessionRunNotice,
  useSessionRunNoticeComputer,
  useSessionRunsElsewhere,
  useSessionRestoredDrafts,
} from './model/stream/use-chat-runs';
export { useChatWakes } from './model/stream/use-chat-wakes';
export {
  STOP_WAITING,
  endedWatchLine,
  queuedWakeLine,
  waitingWakesLine,
  wakeFromLine,
  watchingLine,
  watchRowDetail,
} from './lib/wake-copy';
export type { SessionWorkLeft } from './model/stream/use-session-work-left';
export {
  useHistoryWindowStore,
  useHistoryWindow,
  EMPTY_HISTORY_WINDOW,
} from './model/stream/history-window-store';
export type { HistoryWindowState } from './model/stream/history-window-store';
export {
  useSessionListStore,
  useSessionListSessions,
  useSessionListStatus,
  useSessionListLimit,
  useSessionToolActivity,
  selectSessionActivity,
  useSessionContextReading,
  useSessionBackgroundJobs,
  useSessionRekeyTarget,
} from './model/stream/session-list-store';
export type { SessionContextReading } from './model/stream/session-list-store';
export {
  initSessionStreamBinding,
  resetSessionStreamBinding,
} from './model/stream/session-stream-binding';
export { useGlobalSessionStream } from './model/stream/use-global-session-stream';
export { RECENT_SESSIONS_WINDOW, useRecentSessions } from './model/query/use-recent-sessions';

export { useSessionStatusSignals } from './model/status/use-session-status-signals';
export type {
  SessionBorderKind,
  SessionBorderState,
  SessionStatusSignals,
} from './model/status/use-session-status-signals';
export { useAgentHottestStatus } from './model/status/use-agent-hottest-status';
// Context-health merge resolver (list vs live, live wins) + its pure core.
export {
  useSessionContextHealth,
  resolveSessionContextHealth,
} from './model/context/use-session-context-health';
export type { SessionContextHealth } from './model/context/use-session-context-health';
export { useAgentsAggregateStatus } from './model/status/use-agents-aggregate-status';
export type { UseAgentsAggregateStatusOptions } from './model/status/use-agents-aggregate-status';
export { usePulseMotion, shouldPulse } from './model/status/use-pulse-motion';
export type { PulseMotion } from './model/status/use-pulse-motion';
// Attention-signal model (DOR-339) — single source of per-agent "does this
// need my eyes?" truth for filters, reveal rows, rollup dots, and mute.
export {
  deriveAttention,
  useAgentAttentionMap,
  ATTENTION_THRESHOLDS,
} from './model/status/agent-attention';
export type { AttentionState, LiveBorderKind } from './model/status/agent-attention';
export { useRenameSession } from './model/rename/use-rename-session';
// Rename in place: the chat list's rows open it from their menu.
export { useInlineRename } from './model/rename/use-inline-rename';

// The leaf that holds the live verb, so the sidebar model never has to (R1).
export { SessionVerbLine } from './ui/SessionVerbLine';
export type { SessionVerbLineProps } from './ui/SessionVerbLine';

// Origin — session-origin-legibility: descriptor registry, the row glyph. Ownership — whose a chat is (spec `your-activity-first` D7).
export { ORIGIN_DESCRIPTORS, getOriginDescriptor } from './config/origin-descriptors';
export type { OriginDescriptor } from './config/origin-descriptors';
export { SessionOriginMark } from './ui/SessionOriginMark';
export {
  chatOwnership,
  nonAutomatedSessionIds,
  partitionSessionsByOwnership,
} from './lib/chat-ownership';
export type { ChatOwnership, ChatOwnershipPartition } from './lib/chat-ownership';
export { useSessionOrigin, useSessionStartedBy } from './model/query/use-sessions';
export type { SessionOriginData } from './model/query/use-sessions';

export {
  setSessionRouteContext,
  getSessionRouteContext,
  clearSessionRouteContext,
  useSessionRouteContext,
  type SessionRouteContext,
} from './model/navigation/session-route-context';
export {
  markPendingSessionTarget,
  clearPendingSessionTarget,
  usePendingSessionTarget,
} from './model/navigation/pending-session-target';
export { findCachedSessionRow, findListHoldingSession } from './lib/cached-session-row';
export {
  markSessionListsReset,
  noteSessionListsResetStamp,
  resetSessionListResetMarker,
} from './lib/session-list-reset';
export type { PlacedSession } from './lib/cached-session-row';
export { sessionDetailQueryOptions } from './api/session-detail-query';
export { readPendingSessionStart, type PendingSessionStart } from './api/pending-start';
export type { SessionDetailQueryDeps } from './api/session-detail-query';
