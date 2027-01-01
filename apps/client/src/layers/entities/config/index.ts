/**
 * Config entity — domain hooks for reading and patching the persisted server
 * configuration. Wraps the `/config` Transport endpoints in TanStack Query so
 * any feature can subscribe to live config state and mutate it without each
 * callsite re-implementing the query/key/invalidation plumbing.
 *
 * @module entities/config
 */

export { configKeys, CONFIG_STALE_TIME_MS } from './api/query-keys';
export { useConfig } from './model/use-config';
export { desktopUpdateInfo, installUpdateInfo } from './lib/install-update';
export {
  useExperimentEnabledState,
  useSpacesEnabled,
  useSpacesState,
  useSpacesAccess,
  usePublishedPagesState,
  type ExperimentEnabledState,
  type SpacesAccessState,
} from './model/use-experiment-enabled';
export {
  publishedPagesKey,
  usePublishedPagesAvailable,
} from './model/use-published-pages-available';
export { useConfigSync } from './model/use-config-sync';
export { TELEMETRY_SINK_KEY, useTelemetrySinkView } from './model/use-telemetry-sink-view';
export { useLocalCaller, useTrustedConnection } from './model/use-local-caller';
export { computerWords, type ComputerFacts, type ComputerWords } from './lib/computer-words';
export { useComputerWords } from './lib/use-computer-words';
export { useOnNetwork } from './model/use-on-network';
export { useIsHub } from './model/use-is-hub';
export { useOwnOrigins } from './model/use-own-origins';
export { useEngagedWindow } from './model/use-engaged-window';
export { useRoomTurnLimits } from './model/use-room-turn-limits';
export type {
  RoomSettingsPatch,
  RoomTurnLimits,
  RoomTurnLimitsState,
} from './model/use-room-turn-limits';
export { useDefaultAgentSession, resolveDefaultAgentDir } from './model/use-default-agent-session';
export type { DefaultAgentSession } from './model/use-default-agent-session';
export { useUpdateConfig } from './model/use-update-config';
export { usePromoDismissals, resetLegacyPromoImportForTests } from './model/use-promo-dismissals';
export type { PromoDismissals } from './model/use-promo-dismissals';
export { useWelcomeBack } from './model/use-welcome-back';
export type { WelcomeBackSetting } from './model/use-welcome-back';
export { useStatusBarPrefs, useUpdateStatusBarPrefs } from './model/use-status-bar-prefs';
export {
  usePanelTabPlacements,
  useSetPanelTabPlacement,
  type SetPanelTabPlacement,
} from './model/use-panel-tab-placements';
export { useBlockBuddiesSync } from './model/use-block-buddies-sync';
export { useComposerRichText, useUpdateComposerPrefs } from './model/use-composer-prefs';
export {
  useDmViewEnabled,
  useDmViewState,
  type DmViewState,
  useShowSessions,
  useUpdateDmView,
  useUpdateShowSessions,
  type UpdateDmView,
  type UpdateShowSessions,
} from './model/use-dm-view';
export {
  useNotificationPrefs,
  resetLegacySoundImportForTests,
  type NotificationPrefsPatch,
  type NotificationPrefsState,
} from './model/use-notification-prefs';
export { TelemetryPayloadBlock } from './ui/TelemetryPayloadBlock';
export { TelemetryChannelSample } from './ui/TelemetryChannelSample';
export { TelemetryPayloadToggle } from './ui/TelemetryPayloadToggle';
export { AgentChatsAtOnceRow } from './ui/AgentChatsAtOnceRow';
export { ChangeLimitButton } from './ui/ChangeLimitButton';
export { ClaudeAgentsAtOnceRow } from './ui/ClaudeAgentsAtOnceRow';
/**
 * The row's label and cap, for the Control Center's switch tests.
 *
 * @internal Exported for testing.
 */
export { AGENT_CHATS_LABEL, AGENT_CHATS_LIMIT } from './ui/AgentChatsAtOnceRow';
// Taking something out of a section without taking an agent off the sidebar —
// the one rule every ungroup path (drag, row menu, delete section) goes through.
export {
  ungroupKeepingInReach,
  type HasDirectMessage,
  type UngroupTarget,
} from './model/ungroup-keeping-in-reach';
export {
  useSidebarPrefs,
  useUpdateSidebarPrefs,
  pinItem,
  unpinItem,
  moveToGroup,
  createGroup,
  createSmartGroup,
  convertSmartGroupToManual,
  renameGroup,
  deleteGroup,
  reorderGroup,
  reorderWithinGroup,
  setGroupSortMode,
  setGroupCollapsed,
  isSectionCollapsed,
  sectionSortMode,
  sectionDisplayFilter,
  setSectionCollapsed,
  setSectionSortMode,
  setSectionDisplayFilter,
  setGroupDisplayFilter,
  setGroupMuted,
  setGroupRules,
  muteItem,
  unmuteItem,
  mutedRoomIds,
  moveTargetGroups,
  roomSectionIds,
} from './model/use-sidebar-prefs';
export type { UpdateSidebarPrefs } from './model/use-sidebar-prefs';
export { toSidebarModelPrefs } from './model/sidebar-model-prefs';
export type { SidebarModelPrefs } from './model/sidebar-model-prefs';
