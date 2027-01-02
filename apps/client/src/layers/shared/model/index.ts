/**
 * Shared model — global hooks, Zustand stores, and Transport context.
 *
 * @module shared/model
 */
export { TransportProvider, useOptionalTransport, useTransport } from './TransportContext';
export { useAppStore, type RecentCwd } from './app-store';
export { registerCanvasDocumentClosePreparation } from './app-store/canvas-document-close';
export {
  useAppTabsStore,
  useAppTabs,
  useActiveTabHistory,
  openTabIn,
  closeTabIn,
  pinTabIn,
  duplicateTabIn,
  closeOtherTabsIn,
  moveTabIn,
  type AppTab,
  type AppTabsLayout,
} from './app-tabs/app-tabs-store';
export type { ControlCenterRow, SettingsTab } from './app-store/app-store-panels';
export type { CanvasDocument, BrowserHistoryState } from './app-store/app-store-canvas';
export { documentsInView } from './app-store/app-store-canvas';
export type { RoomCanvasActiveIds, RoomCanvasUnread } from './app-store/app-store-room-canvas';
export { roomDocumentsInView } from './app-store/app-store-room-canvas';
export type { PipContent } from './app-store/app-store-pip';
export { useDialogTabState } from './use-dialog-tab-state';
export {
  useTheme,
  useResolvedTheme,
  useThemeStore,
  type Theme,
  type ResolvedTheme,
} from './use-theme';
export { useReportIssue } from './report-issue/use-report-issue';
export { useIsMobile } from './media/use-is-mobile';
export { useMediaQuery } from './media/use-media-query';
export { useIsBelowDesktop } from './media/use-is-below-desktop';
export { useIsTouchOnly } from './media/use-is-touch-only';
export { useVisualViewportBottomInset } from './viewport/use-visual-viewport-inset';
export { useFavicon } from './use-favicon';
export { useDocumentTitle, type DocumentTitleState } from './use-document-title';
export { useElapsedTime } from './use-elapsed-time';
export {
  useIdleDetector,
  type IdleDetectorOptions,
  type IdleDetectorState,
} from './use-idle-detector';
export { QUIET_MS, useInteractiveShortcuts } from './use-interactive-shortcuts';
export { STILL_FOR_MS, useStillAnswers } from './interaction/use-still-answers';
export { useLongPress } from './interaction/use-long-press';
export type { LongPressState } from './interaction/use-long-press';
export {
  useFeatureEnabled,
  useFeatureEnabledState,
  type FeatureEnabledState,
} from './server-config/use-feature-enabled';
export {
  SPACES_EXPERIMENT,
  DOCS_EXPERIMENT,
  BLOCK_BUDDIES_EXPERIMENT,
  isPublishedPagesEnabled,
  isExperimentEnabled,
  readExperimentEnabled,
  readDmViewEnabled,
  officialSpaceLink,
  readAnySpaceReachable,
} from './server-config/experiments';
export {
  useAccountUsage,
  mergeAccountUsage,
  seedAccountUsage,
  type AccountUsageView,
  type UseAccountUsageOptions,
} from './server-config/use-account-usage';
export { useAccountUsageSync } from './server-config/use-account-usage-sync';
export {
  useAccountEligibility,
  notAllowedLine,
  NOT_USED_IN_ANY_PROJECT,
  type AccountEligibilityView,
} from './server-config/use-account-eligibility';
export {
  useClaudeAccounts,
  type ClaudeAccountEntry,
  type ClaudeAccountsView,
} from './server-config/use-claude-accounts';
export { useAccountNamer, type NamedAccount } from './server-config/use-account-namer';
export {
  cloudCreditsKeys,
  useCloudCredits,
  useDismissCreditsNotice,
  useKeepCreditsOutOfProject,
  useSetCreditsDefault,
  useUndoFilledCredits,
} from './server-config/use-cloud-credits';
// The one `/config` query key, here rather than in `entities/config` because
// `shared/` reads config too and may not import an entity. `entities/config`
// re-exports it, so nothing above changes its import.
export {
  accountKeys,
  configKeys,
  CONFIG_STALE_TIME_MS,
  CONFIG_WRITE_MUTATION_KEY,
} from './server-config/query-keys';
export { useCoalescedInvalidation } from './query/use-coalesced-invalidation';
export type {
  QueryInvalidation,
  CoalescedInvalidationOptions,
} from './query/use-coalesced-invalidation';
export { useNow } from './use-now';
export {
  CreditsOfferProvider,
  useCreditsOfferSlot,
  type CreditsOfferProps,
  type CreditsOfferSlot,
} from './credits-offer/credits-offer-slot';
export {
  LinkChipProvider,
  useLinkChipSlot,
  type LinkChipAnchorProps,
  type LinkChipRenderProps,
  type LinkChipSlot,
} from './link-chip/link-chip-slot';
export { useCommunityAuthority } from './use-community-authority';
export {
  commitCommunityRouteEpoch,
  getCommunityRouteEpoch,
  communityRefFromRouteDestination,
  useCommunityRouteEpoch,
  type CommunityRouteEpoch,
} from './navigation/community-route-epoch';
// "Has the read answered?" — `isLoading` corrected for the persisted cache. Read
// its doc before reaching for `isLoading` on any surface that renders an
// empty state.
export { usePendingRead } from './query/use-pending-read';
// The WAI-ARIA feed pattern. `Feed` (in `shared/ui`) and `feedArticleProps`
// are what a surface uses; `useFeedKeyboardNav` and `FEED_ARTICLE_ATTR` are the
// parts a surface only needs if it builds its own container, which nothing does
// yet — so knip flags them, and they stay: the room timeline and the thread
// panel both reach for `Feed` itself, and a hook a later surface has to go
// fishing for is a hook that surface reimplements.
export { useFeedKeyboardNav, FEED_ARTICLE_ATTR } from './feed/use-feed-keyboard-nav';
export type {
  FeedKeyboardNav,
  FeedKeyboardNavOptions,
  FeedBeyondRenderedHandler,
} from './feed/use-feed-keyboard-nav';
export { feedArticleProps } from './feed/feed-articles';
export type { FeedPosition, FeedArticleProps } from './feed/feed-articles';
export {
  useAgentCreationStore,
  type CreationMode,
  type CreationOrigin,
  type CreationSeed,
  type CreationSeedTemplate,
  type CreationOpenOptions,
} from './agent-creation-store';
export { useImportProjectsStore } from './import-projects-store';
export { useFeedbackDialogStore } from './feedback-dialog/feedback-dialog-store';
export {
  useAgentBirthStore,
  useAgentBirthRecord,
  type AgentBirthRecord,
} from './agent-birth/agent-birth-store';
export type {
  ChatMessage,
  ChatStatus,
  MessageGrouping,
  GroupPosition,
  MessageAuthor,
  TransportErrorInfo,
} from './chat-message-types';
export { useTabVisibility } from './use-tab-visibility';
export {
  useBrowserNotificationPermission,
  refreshNotificationPermissionForTests,
  type BrowserNotificationPermission,
  type BrowserNotificationPermissionState,
} from './use-notification-permission';
export { useFilterState, type UseFilterStateReturn } from './use-filter-state';
export {
  EventStreamProvider,
  useEventStream,
  useEventSubscription,
  type EventHandler,
  type SubscribeFn,
  type KnownEvent,
  type EventStreamContextValue,
} from './event-stream-context';
export {
  useExtensionRegistry,
  useSlotContributions,
  createInitialSlots,
  createDialogOpenState,
  isExtensionContributionId,
  SLOT_IDS,
  type SlotId,
  type SlotContributionMap,
  type BaseContribution,
  type SidebarFooterContribution,
  type SidebarBodyContribution,
  type DashboardSectionContribution,
  type CommandPaletteContribution,
  type DialogContribution,
  type DialogOpenState,
  type SettingsTabContribution,
  type RightPanelContribution,
  type SuggestionChipContribution,
  type ExtensionPageContribution,
  type StatusBarContribution,
  type TabMarker,
  useTabMarker,
  usePageBadge,
  menuExtensionPages,
  useMenuExtensionPages,
  useExtensionPageAtPath,
  type ExtensionPageAtPath,
} from './extension-registry';
export { dialogSearchSchema, mergeDialogSearch, type DialogSearch } from './dialog-search-schema';
export {
  useSettingsDeepLink,
  useTasksDeepLink,
  useProfileDeepLink,
  useOpenConnections,
  clearedDialogSearch,
  isDualSignalDialog,
  SETTINGS_RELINK_SECTION,
  takeProfileOpener,
  clearProfileOpener,
  type DialogDeepLink,
  type ProfileDeepLink,
} from './use-dialog-deep-link';
export { useDeepLinkScroll } from './use-deep-link-scroll';
export {
  useScrollOverflow,
  type ScrollOverflow,
  type ScrollAxis,
} from './scroll/use-scroll-overflow';
export { revealInScroller } from './scroll/reveal-in-scroller';
export { useSafeSearch, useSafeNavigate, useSafePathname } from './use-safe-router';
export {
  useInPlaceNavigate,
  type InPlaceNavigate,
  type InPlaceNavigateOptions,
  type InPlaceSearchUpdater,
  type InPlaceNavigationState,
  type InPlaceBaseDestination,
} from './use-in-place-navigate';

export { useMenuCloseFocusGuard } from './interaction/use-menu-close-focus-guard';
export type { MenuCloseFocusGuard } from './interaction/use-menu-close-focus-guard';
export { useInlineEditorSettle } from './interaction/use-inline-editor-settle';
export type { InlineEditorSettle } from './interaction/use-inline-editor-settle';
export { useDragVsTapGuard } from './interaction/use-drag-vs-tap-guard';
export type {
  DragVsTapGuard,
  DragVsTapPoint,
  DragVsTapClick,
} from './interaction/use-drag-vs-tap-guard';
export {
  useRovingFocus,
  SIDEBAR_ACTIONS_ATTRIBUTE,
  SIDEBAR_DRAGGING_ATTRIBUTE,
  SIDEBAR_GLYPH_ACTION_ATTRIBUTE,
  SIDEBAR_ROW_ATTRIBUTE,
  SIDEBAR_SECTION_ACTION_ATTRIBUTE,
  SIDEBAR_SECTION_TOGGLE_ATTRIBUTE,
  SIDEBAR_TRAILING_ACTION_ATTRIBUTE,
} from './interaction/use-roving-focus';
export type { SidebarDragActivatorProps } from './interaction/use-roving-focus';
export { useRovingGrid } from './interaction/use-roving-grid';
export {
  PanelResourceChrome,
  PanelResourceVisible,
  useUnifiedPanelChrome,
  useTerminalResourceChrome,
} from './panel-resources/chrome';
export { useVisualViewportBounds } from './viewport/use-visual-viewport-bounds';
export {
  documentPanelScope,
  legacyDocumentPanelScope,
  readPanelViewPreferences,
  roomDocumentClosedKey,
  roomDocumentPanelScope,
} from './panel-resources/preferences';
export type { PanelViewPreference, PanelViewPreferences } from './panel-resources/preferences';
