/**
 * Shared lib — domain-agnostic utilities and helpers.
 *
 * @module shared/lib
 */
export { cn } from './utils';
export {
  isAmbientTask,
  partitionAmbientTasks,
  type AmbientTaskInput,
  type PartitionedAmbientTasks,
} from './ambient-tasks';
// Re-exported from `@dorkos/shared` so client code keeps importing it from the
// `lib` barrel; the definition moved there when the server started needing it
// too (spec `canvas-agent-seat`).
export { canvasViewForContent, type CanvasView } from '@dorkos/shared/canvas-view';
export { resolveApiBaseUrl } from './api-base-url';
export { getDesktopAdmin, restartDorkOS, unwrapDesktopAdminResult } from './desktop-admin';
export { getCertificateFilePicker, type CertificateFilePicker } from './certificate-file-picker';
export {
  getTerminalCommandBridge,
  type TerminalCommandBridge,
  type TerminalCommandStatus,
} from './terminal-command';
export { getDesktopShellLogExcerpt } from './desktop-shell-log';
export {
  captureAppShot,
  captureAppView,
  getAppCaptureRoot,
  AppCaptureError,
  type AppCaptureReason,
  type AppCaptureRegion,
  type AppCaptureShot,
} from './app-capture';
export { MODELS_KEY } from './models-query-key';
export {
  getAuthRequired,
  setAuthRequired,
  getSignInWith,
  setSignInWith,
  resetSignInWithForTests,
  type SignInWith,
  subscribeAuthRequired,
  getOwnerSetupRequest,
  requestOwnerSetup,
  clearOwnerSetupRequest,
  subscribeOwnerSetupRequest,
  type OwnerSetupRequest,
} from './auth-signal';
export {
  requestPersonStepUp,
  finishPersonStepUp,
  getPersonStepUpOpen,
  getPersonStepUpDismissible,
  subscribePersonStepUp,
  type PersonStepUpOptions,
} from './person-step-up-signal';
export { readPersonProof, writePersonProof } from './person-proof-store';
export { installPersonAwareFetch, personAwareFetch } from './person-aware-fetch';
export {
  appVersionAwareFetch,
  appVersionHeadersForChange,
  noteAppVersionAnswer,
  getAppOutdated,
  installAppVersionGuard,
  subscribeAppOutdated,
} from './app-version-guard';
export {
  STEP_UP_NOT_ALLOWED_MESSAGE,
  STEP_UP_NOT_CONFIRMED_MESSAGE,
  finishActionStepUp,
  isStepUpNotConfirmed,
  getActionStepUpAfterExpiry,
  getActionStepUpAfterDifferent,
  getActionStepUpShowing,
  getActionStepUpWaiting,
  noteStepUpReload,
  openActionStepUpFromLink,
  reloadToConfirm,
  requestActionStepUp,
  stepUpReloadedFor,
  subscribeActionStepUp,
  type ActionStepUpOutcome,
} from './action-step-up-signal';
export {
  confirmCommunityAuthority,
  getCommunityAuthority,
  getCommunityConnectionGeneration,
  invalidateCommunityAuthority,
  isCommunityAuthorityCurrent,
  registerCommunityAuthorityCleanup,
  subscribeCommunityAuthority,
  subscribeCommunityConnectionGenerations,
  tombstoneCommunityConnection,
  type CommunityAuthoritySnapshot,
  type ConfirmedCommunityAuthority,
} from './community-authority-state';
export { isMac, isDesktopDarwin, isDesktopShell, localDeviceNoun } from './platform';
export {
  TEAM_VIEWS,
  DEFAULT_TEAM_VIEW,
  LEGACY_TABLE_VIEW,
  normalizeTeamView,
  type TeamViewMode,
} from './team-view';
// `router-search` is deliberately OFF this barrel: it builds the router's
// search functions from `@tanstack/react-router` at import time, and dozens of
// tests mock that package wholesale. Its one reader, `router.tsx`, imports it
// directly.
export {
  EXTENSION_PAGE_PREFIX,
  EXTENSION_PAGE_ROUTE_PATHS,
  EXTENSION_PAGE_PATH_PATTERN,
  parseExtensionPagePath,
  extensionPageHref,
  hasPageParams,
  matchExtensionPage,
  listedPageAt,
  type ExtensionPagePath,
  type ExtensionPageMatch,
  type ListedPage,
  type MatchablePage,
} from './extension-page-path';
export {
  APP_ROUTE_PATHS,
  classifyLink,
  DORK_LINK_ROUTE_PATHS,
  declaredScheme,
  describeRefusal,
  internalRoutePath,
  plainAppAddress,
  ADDRESS_SEARCH_PARAMS,
  isWebUrl,
  linkRefusalHere,
  openLink,
  openExternalLink,
  openExternalWindowLater,
  redactForLog,
  registerLinkNavigator,
  registerTabOpener,
  supportsNewTab,
  supportsSeparateWindow,
  type BlockedLink,
  type BlockedLinkReason,
  type LinkRefusal,
  type PendingExternalWindow,
  type ClassifiedLink,
  type ExternalLink,
  type InternalLink,
  type LinkNavigation,
  type LinkNavigator,
  type LinkTarget,
  type OpenLinkOptions,
  type OpenExternalLinkOptions,
  type TabOpener,
} from './link-navigation';
export { initialOf } from './initial-of';
export { isDynamicImportError } from './dynamic-import-error';
export { LAUNCH_STARTED_AT } from './launch-started-at';
export {
  accountWindow,
  barTone,
  chipState,
  claudeAccountName,
  claudeAccountOptions,
  CREDITS_ACCOUNT_COLOR,
  CREDITS_ACCOUNT_LABEL,
  formatAsOf,
  accountIdentity,
  formatBackIn,
  formatResetDay,
  formatResetTime,
  isAbsoluteAccountPath,
  isStale,
  limitScopeOf,
  limitStateOf,
  limitSubject,
  limitText,
  modelBucketName,
  nearestWindow,
  planName,
  windowShortName,
  type AccountIdentity,
  type AccountWindow,
  type BarTone,
  type ChipState,
  type ClaudeAccountRef,
  type LimitState,
  type SessionLimitView,
} from './claude-accounts';
export { ACCOUNT_LEAVE_WORDS } from './account-leave-words';
export { isBypassPermissionMode, permissionModeLabel } from './permission-mode';
// The permission-mode derivation rules live in `@dorkos/shared` so the server's
// tests can run every runtime's declared modes through the real functions (see
// that module's header). Re-exported here so client code has one import path.
// `warnTier`/`TrustWarnTier` used to be re-exported here. They were the
// client's severity ladder while a permission mode could earn red; the colour
// economy reads the stop instead now (`shared/ui/trust-tone`), which left them
// with no caller anywhere, so they are gone from `@dorkos/shared` too rather
// than left standing as a suggestion to reach for the retired rule.
export {
  stopExpectation,
  isDivergent,
  isBypassSemantics,
  isAutonomyStop,
  // The one rule for "is this level above that one", used by the schedule
  // approval card to decide whether the operator's own stop is a RAISE on the
  // mode a proposed schedule was clamped to (DOR-2100). Read from the shared
  // semantics rather than compared as ids, for the reason that module exists:
  // an id table is right until a runtime ships a mode nobody added to it.
  isTightening,
  // Whether one level is no looser than another: the chip reads it to show
  // the level a network turn actually runs at (DOR-3037).
  isNoLooserThan,
  levelOfMode,
  actsWithoutAsking,
  isSilentReadOnly,
  isWorkingMode,
  resolveTrustStops,
  resolveStopMode,
  startModeFor,
  findWorkingMode,
  type TrustStop,
} from '@dorkos/shared/permission-semantics';
export { operatorStopForRuntime, resolveConfiguredStopMode } from './unattended-form-defaults';
export { isSessionRequestReady } from './session-request-scope';
export { rankMatch, type MatchTier, type RankMatchResult } from './rank-match';
export { buildClientReport } from './build-issue-report';
export { captureClientEnvironment, type ClientEnvironment } from './client-environment';
export { reportClientError, installClientErrorHandlers } from './client-error-reporter';
export { getBreadcrumbs, installBreadcrumbHandlers, redactBreadcrumb } from './breadcrumbs';
export {
  stashPendingFeedback,
  takePendingFeedback,
  type PendingFeedback,
} from './pending-feedback';
// `formatActivityLabel` is deliberately NOT re-exported here. It is one rung of
// the honesty ladder, and every surface reaches it through `activityVerb` below
// so that one turn cannot be described two ways (BC-37). Withdrawing it from
// the barrel is what makes that a structural fact rather than a convention: the
// only importable path to it is a relative one inside `shared/lib`.
export { getToolLabel, getMcpServerBadge, parseMcpToolName } from './tool-labels';
export { ToolArgumentsDisplay } from './tool-arguments-formatter';
export {
  AGENT_EMOJI_SET,
  AGENT_COLOR_PRESETS,
  fnv1aHash,
  hashToHslColor,
  hashToEmoji,
  generateCircleFavicon,
  generateTasksFrames,
  setFavicon,
} from './favicon-utils';
export { playNotificationCue, type NotificationCue } from './notification-sound';
export { playSliderTick, playCelebration } from './sound';
export { formatCompactAge } from './format-compact-age';
export { bucketElapsedMs, type ElapsedBucket } from './bucket-elapsed-ms';
export { COLLAPSE_VARIANTS, COLLAPSE_TRANSITION } from './collapse-motion';
export { listWaitingKinds } from './waiting-kinds';
// Only the function: `RESOLVE_HOLD_S` and `MELT_S` are the curve's own numbers
// and nothing outside the module reads them (its own test imports the file
// directly). Putting them on the barrel would be three exports where one is used.
export { askExitTransition } from './ask-exit-transition';
export { shortenHomePath, formatRelativeTime } from './session-utils';
export {
  type FontFamilyKey,
  type FontConfig,
  DEFAULT_FONT,
  getFontConfig,
  isValidFontKey,
  FONT_CONFIGS,
} from './font-config';
export { loadGoogleFont, removeGoogleFont, applyFontCSS, removeFontCSS } from './font-loader';
export {
  CelebrationEngine,
  type CelebrationLevel,
  type CelebrationEvent,
  type CelebrationEngineConfig,
} from './celebrations/celebration-engine';
export { RADIAL_GLOW_STYLE, MINI_SPRING_CONFIG, SHIMMER_STYLE } from './celebrations/effects';
export {
  fireCelebration,
  rectToCelebrationOrigin,
  DEFAULT_CELEBRATION_ORIGIN,
  type CelebrationOrigin,
} from './celebrations/celebration-effects';
export {
  STORAGE_KEYS,
  FONT_SCALE_MAP,
  MAX_RECENT_CWDS,
  MAX_CANVAS_DOCUMENTS,
  MAX_RIGHT_PANEL_LAYOUTS,
  TIMING,
  LONG_PRESS_DRIFT_PX,
  QUERY_TIMING,
  CELEBRATIONS,
  TIME_UNITS,
  SSE_RESILIENCE,
  SETTINGS_TAB_DIRECTORY,
  settingsTabsFor,
  SETTINGS_ADVANCED_GROUP,
  type BuiltInSettingsTab,
  type SettingsTabEntry,
} from './constants';
export type { FileEntry } from './file-types';
export { createChannel, type Channel } from './broadcast-channel';
export {
  SHORTCUTS,
  SHORTCUT_GROUP_LABELS,
  SHORTCUT_GROUP_ORDER,
  formatShortcutKey,
  getShortcutsGrouped,
  type ShortcutDef,
  type ShortcutGroup,
} from './shortcuts';
export {
  DEFAULT_TEXT_EFFECT,
  resolveStreamdownAnimation,
  useTextEffectConfig,
} from './text-effects';
export type { TextEffectMode, TextEffectConfig } from './text-effects';
export { STREAMDOWN_TRANSLATIONS } from './streamdown-translations';
export { DURATION, EASE, SPRING, STAGGER, installReducedMotion } from './motion';
export { useAppForm, withForm, formOptions, useFieldContext, useFormContext } from './form';
export { formatDuration } from './format-duration';
export { humanizePackageName, packageDisplayLabel, isSingleEmoji } from './humanize-name';
export { readableForeground } from './readable-foreground';
export { truncateMiddle } from './truncate-middle';
export {
  ADDRESS_NOTICES,
  ADDRESS_PLACEHOLDER,
  ADDRESS_SEARCH_URL,
  describeAddress,
  isLoopbackHost,
  isThisAppsAddress,
  normalizeAddressInput,
  type AddressDisplay,
  type AddressInput,
  type AddressInputOptions,
  type PageAddress,
} from './browser-address';
export { queryClient, createQueryClientConfig, isStreamOwnedQuery } from './query-client';
// `createBootCache` and `BootCache` are NOT here, for the same reason the two
// Transports are not: building a cache asks `instanceof HttpTransport`, so
// `query-persister` loads the whole HTTP transport. Its callers — the app root
// and the two specs that drive a real cache — import
// `@/layers/shared/lib/query-persister`. What is left below needs no transport
// at all: the wipe a sign-out does, the allow-list, and the storage key.
export {
  clearBootCache,
  isBootQueryKey,
  bootCacheStorageKey,
  BOOT_CACHE_KEY_PREFIX,
  BOOT_CACHE_DISABLED_KEY,
  BOOT_CACHE_MAX_AGE_MS,
} from './boot-cache-keys';
export { classifyContent, type ContentType } from './classify-content';
export { resolveAgentVisual } from './resolve-agent-visual';
export type { AgentVisual, AgentVisualSource } from './resolve-agent-visual';
export type { IdentityOrigin } from './identity-origin';
export { resolveIdentityFace } from './identity-face';
export type {
  IdentityFace,
  IdentityFaceInput,
  IdentityFaceOverride,
  IdentityRecord,
} from './identity-face';
export { useCopyFeedback } from './use-copy-feedback';
export { dorkShareUrl, shareableAppUrl } from './share-link';
// Close the modal flyout an action was pressed in BEFORE the action runs — the
// `pointer-events: none` hazard, in one place. See the module's own doc.
export { createModalHandoff } from './modal-handoff';
export { useRenderSlot, useLatest, useStableCallback, type RenderSlot } from './use-render-slot';
export {
  executeUiCommand,
  isLocalUiOnlyCommand,
  revealCanvas,
  revealBrowser,
  revealForContent,
  type DispatcherContext,
  type DispatcherStore,
  type UiCommandOrigin,
} from './ui-action-dispatcher';
export { registerExtensionRemount, requestExtensionRemount } from './extension-remount';
export {
  getExtensionLoadFailed,
  setExtensionLoadFailed,
  subscribeExtensionLoadFailed,
  useExtensionLoadFailed,
} from './extension-load-status';
export {
  composerFileReference,
  registerComposerInsert,
  requestComposerInsert,
} from './composer-insert';
export { FILE_PATH_DRAG_TYPE, hasFilePathDrag, readFilePathDrag } from './file-drag';
// The size caps and the quality dial stay on the module rather than the barrel —
// they document `compressImage`'s behaviour, and nothing outside it decides
// anything from them. The DECODE bound is the exception, and is out here because
// it has a second consumer: the element crop decodes a capture of its own, hits
// the same "an `Image` may fire neither `load` nor `error`" hazard, and must
// give up after the same interval rather than pick a number of its own.
export {
  compressImage,
  IMAGE_DECODE_TIMEOUT_MS,
  ImageCompressError,
  isAcceptableImageDataUrl,
  type ImageCompressReason,
} from './image-compress';
export {
  buildUiStateSnapshot,
  prepareUiStateForSend,
  clearUiStateSendCache,
  type UiStateSource,
  type PreparedUiState,
} from './ui-state-snapshot';
export {
  textFilter,
  enumFilter,
  dateRangeFilter,
  booleanFilter,
  numericRangeFilter,
  createFilterSchema,
  createSortOptions,
  applySortAndFilter,
  isEnumFilter,
  type FilterDefinition,
  type EnumFilterDefinition,
  type FilterSchema,
  type FilterValues,
} from './filter-engine';
export { getAgentDisplayName, slugifyAgentName } from '@dorkos/shared/validation';
export { AGENT_IDENTITY_LIMIT_MS, useGaveUpWaiting, useWaitedPast } from './use-waited-past';
export {
  buildTimelineRows,
  relayTimelineRows,
  unreadPlacement,
  GROUP_GAP_MS,
} from './group-timeline';
export type {
  TimelineItem,
  TimelineRow,
  DayDividerRow,
  UnreadDividerRow,
  PositionedItem,
  UnreadPlacement,
} from './group-timeline';
export {
  agentRunsOnCredits,
  describeAgentExecution,
  effortLabel,
  knownModelsFrom,
} from './execution-config';
export type {
  AgentExecutionReport,
  DescribeAgentExecutionInput,
  ExecutionBreakage,
  ExecutionBreakageKind,
  ExecutionDeviation,
  KnownAccount,
} from './execution-config';

export {
  activityClause,
  activitySentence,
  activityVerb,
  WAITING_ON_YOU_VERB,
} from './activity-verb';

export { setAskDorkBotOrigin, takeAskDorkBotOrigin } from './ask-dorkbot-origin';
// `overnightBoundary` is deliberately NOT re-exported here, for the same reason
// `row-grammar` is not: one of its two callers is the sidebar model, which a
// source-level contract forbids from value-importing this barrel at all (it
// pulls in the sound player, the celebration engine and a dozen other side
// effects).
// Both callers deep-import the leaf module, which imports nothing.
export { isNewer } from './version-compare';

// A refused decision, in words a person can act on. Shared because two card
// families answer things a server can refuse — capability approvals and the
// Ask — and one of them would otherwise have to reach into the other's lib.
export { describeDecisionRefusal } from './decision-refusal';
export type { DecisionRefusal } from './decision-refusal';

// Every link into a conversation — navigate targets and hrefs alike (DOR-2077).
export { SESSION_ROUTE, sessionHref, toSession, sessionSearchSchema } from './session-link';
export type { SessionTarget, SessionSearch } from './session-link';
export { awayFromTheComputerSentence, serverSentence } from './server-sentence';

export { appRoutes } from './route-factory';
export { dorkLinkBeforeLoad, type DorkLinkBeforeLoadArgs } from './dork-link-route';

export { newSessionTarget, sessionLocationTarget } from './session-link';
export { WORK_PANEL_ID } from './right-panel-tab-ids';

export {
  bootCacheSignInCheck,
  forgetBootCacheOnSignOut,
  resumeBootCacheAfterSignIn,
} from './boot-cache-session';

export { signedInDevicesKey } from './auth-query-keys';
export {
  errorFromReading,
  readResponseError,
  responseError,
  responseErrorDetails,
  type ResponseError,
  type ResponseErrorReading,
} from './response-error';
