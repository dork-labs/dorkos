/**
 * Extension API — public contract for DorkOS extensions.
 *
 * Extension authors type against this package. The host provides the implementation.
 *
 * @module @dorkos/extension-api
 */
export {
  EXTENSION_ID_REGEX,
  ExtensionManifestSchema,
  SettingOptionSchema,
  SettingDeclarationSchema,
  StorageMigrationSchema,
  StorageDeclarationSchema,
  ExtensionToolDeclarationSchema,
  ExtensionSkillDeclarationSchema,
  EXTENSION_TOOL_TIMEOUT_MAX_SECONDS,
  EXTENSION_TOOL_TIMEOUT_DEFAULT_SECONDS,
  WORKER_RUNTIME_REFUSAL,
  ALLOW_NEEDS_SUBPROCESS,
  EXTERNAL_HOSTS_NEED_ALLOW_NET,
  NO_SERVER_CODE_TO_ISOLATE,
  ALLOW_NET_MAX,
  ALLOW_RUN_MAX,
  ISOLATION_MEMORY_MB,
} from './manifest-schema.js';
export {
  EXTENSION_CONTRIBUTION_KEYS,
  GRACE_CONTRIBUTION_KEYS,
  CONTRIBUTION_WORDS,
  contributionWords,
  declaredContributions,
  declaresContribution,
  isContributionKey,
} from './contribution-slots.js';
export type { ExtensionContributionKey } from './contribution-slots.js';
export {
  normalizedAppName,
  reservedAppNameProblem,
  RESERVED_APP_NAME_CODE,
  RESERVED_APP_NAME_MESSAGE,
  MIXED_SCRIPT_APP_NAME_MESSAGE,
  UNUSUAL_LETTER_APP_NAME_MESSAGE,
} from './reserved-names.js';
export {
  parseNetEntry,
  isNetEntryError,
  formatNetEntry,
  matchesNetEntry,
  isNetEntryCovered,
  NET_ENTRY_JUST_HOST,
  NET_ENTRY_LOCAL_NEEDS_PORT,
} from './net-allowlist.js';
export type { ParsedNetEntry, NetEntryError, NetEntryKind } from './net-allowlist.js';
export {
  runEntryProblem,
  isAbsoluteProgramPath,
  RUN_ENTRY_ONE_PROGRAM,
  RUN_PROGRAM_NOT_FOUND,
} from './run-allowlist.js';
export type {
  ExtensionManifest,
  SecretDeclaration,
  SettingOption,
  SettingDeclaration,
  DataProxyConfig,
  ServerCapabilities,
  ExtensionCapabilities,
  StorageMigration,
  StorageDeclaration,
  ExtensionToolDeclaration,
  IsolationRuntime,
  ExtensionAllow,
  ExtensionLimits,
} from './manifest-schema.js';
export {
  APP_ROUTE_METHODS,
  calledApps,
  decideAppCall,
  decideAppNavigate,
  exportedAccess,
  openableApps,
  routeMatches,
  MAX_ITEM_PATH_LENGTH,
  MAX_ITEM_PATH_SEGMENTS,
  type AppCallDecision,
  type AppCallRefusal,
  type AppNavigateDecision,
  type AppNavigateRefusal,
  type AppExportRoute,
  type AppRouteMethod,
  type CalledAppEntry,
  type CrossAppManifest,
  type ExtensionExports,
  type PersonOnlyRule,
} from './cross-app.js';
export type {
  ExtensionAPI,
  ExtensionDialogControls,
  ExtensionDialogProps,
  ExtensionPointId,
  ExtensionReadableState,
  ExtensionPageProps,
  ExtensionPageOptions,
  ExtensionTabPlacement,
  ProjectRef,
  StatusBarItemOptions,
  StatusBarSlotContext,
  TrackerItemRef,
  DecisionActions,
  DecisionAnswer,
  DecisionAnswerResult,
  ExtensionDecisionView,
} from './extension-api.js';
export type { StartWorkInput } from './start-work.js';
export {
  PAGE_BADGE_STATUSES,
  PAGE_BADGE_SENTENCE_MAX,
  pageBadgeProblem,
  copyPageBadge,
} from './page-badge.js';
export type { ExtensionPageBadge, PageBadgeStatus } from './page-badge.js';
export { StartWorkError } from './start-work.js';
export { RoomAccessError, ROOM_THREAD_REPLY_MAX_CHARS } from './room-threads.js';
export {
  ForwardError,
  FORWARD_ITEM_ID_MAX_CHARS,
  FORWARD_ITEM_TITLE_MAX_CHARS,
  FORWARD_TEXT_MAX_CHARS,
  FORWARD_STAMPS_MAX,
} from './agent-forward.js';
export type {
  ExtensionForwardApi,
  ForwardAgent,
  ForwardErrorCode,
  ForwardInput,
  ForwardReceipt,
  ForwardReply,
  ForwardStamp,
} from './agent-forward.js';
export type {
  ExtensionRoomsApi,
  RoomAccessErrorCode,
  RoomRef,
  RoomThread,
  RoomThreadAuthor,
  RoomThreadEntry,
} from './room-threads.js';
export {
  EXTENSION_EVENT_KINDS,
  EXTENSION_EVENT_CATEGORIES,
  EXTENSION_EVENT_DECLARATIONS,
  extensionEventCategory,
  isExtensionEventDeclared,
} from './extension-events.js';
export type {
  ExtensionEvent,
  ExtensionEventKind,
  ExtensionEventCategory,
  ExtensionEventDeclaration,
  ExtensionEventsAPI,
  ExtensionSessionStartedEvent,
  ExtensionSessionEndedEvent,
  ExtensionSessionSwitchedEvent,
  ExtensionTurnStartedEvent,
  ExtensionTurnCompletedEvent,
  ExtensionToolActivityEvent,
  ExtensionRelayMessageEvent,
} from './extension-events.js';
export type {
  ExtensionStatus,
  ExtensionRecord,
  ExtensionRecordPublic,
  ExtensionCalledAppPublic,
  ExtensionModule,
  ExtensionOrigin,
  ExtensionToolCheckSummary,
  ExtensionToolStatus,
  ExtensionIsolation,
  ExtensionResolvedProgram,
  ExtensionSkillStatus,
} from './types.js';
export type {
  SecretStore,
  SettingsStore,
  DataProviderContext,
  ServerExtensionRegister,
  ServerExtensionRegisterResult,
  ServerExtensionHandlers,
  ExtensionFetchHandler,
  AccountsApi,
  AccountSummary,
  AccountUsage,
  AccountAdvisor,
  AccountCandidate,
  AdvisorContext,
  AdvisorRanking,
  SessionInfo,
  LimitedSessionInfo,
  ProjectInfo,
  ProjectsApi,
  LimitedPlan,
  CarryOverSeed,
  InboxApi,
  InboxLimit,
  DecisionInput,
  RaisedDecision,
  DecisionOutcome,
  DecisionActor,
  DecisionActionEvent,
  DecisionActionResult,
  DecisionOffer,
  DecisionWatch,
  RecordedDecisionInput,
  ProjectSettingsReader,
  SessionsApi,
} from './server-extension-api.js';
export type { ToolsApi, ExtensionToolHandler, ExtensionToolCall } from './extension-tools.js';

export {
  EXTENSION_BUNDLE_GLOBAL,
  EXTENSION_CLIENT_API_VERSION,
  needsClientUpdate,
} from './frame-api.js';
export type {
  AppNavigateResult,
  AppNavigateResultRefusal,
  FrameCanvasContent,
  FrameExtensionAPI,
} from './frame-api.js';
