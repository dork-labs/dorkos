/**
 * Status feature — the composer status line and the Session panel behind its `⋯`.
 *
 * @module features/status
 */
export { StatusLine } from './ui/StatusLine';
export { CwdItem } from './ui/CwdItem';
export { GitStatusItem } from './ui/GitStatusItem';
export { PermissionModeItem } from './ui/PermissionModeItem';
export { NetworkTurnCapPill } from './ui/NetworkTurnCapPill';
export { MakeDefaultStopLine } from './ui/MakeDefaultStopLine';
export { useMakeDefaultStop } from './model/use-make-default-stop';
export type { MakeDefaultStopLineProps } from './ui/MakeDefaultStopLine';
export { ReadOnlyModeNotice } from './ui/ReadOnlyModeNotice';
export { useReadOnlyModeHint } from './model/use-read-only-mode-hint';
export { useSessionPermissionPicker } from './model/permission-picker-store';
export { PlanModeItem } from './ui/PlanModeItem';
export { RuntimeItem } from './ui/RuntimeItem';
export { AccountItem } from './ui/AccountItem';
export { AccountBadge, AccountBadgeView } from './ui/AccountBadge';
export { useSessionAccount, accountChipPromotion } from './model/use-session-account';
export { useStatusUsage } from './model/use-status-usage';
export type { SessionAccount, SessionTrackerItem } from './model/use-session-account';
export { AutoModeConfirmDialog } from './ui/AutoModeConfirmDialog';
export { ModelConfigPopover } from './ui/ModelConfigPopover';
export { ContextItem } from './ui/ContextItem';
export type { ContextCompactAction } from './ui/ContextItem';
export { UsageStatusItem } from './ui/UsageStatusItem';
export { hasRenderableUsage, showsStaleMark } from './lib/account-usage-status';
export type { UsageSource } from './lib/account-usage-status';
export { UsageRevealPopover } from './ui/UsageRevealPopover';
export { ConnectionItem } from './ui/ConnectionItem';
export { SubagentsItem } from './ui/SubagentsItem';
export { SessionPopover } from './ui/SessionPopover';
export { useGitStatus, isGitStatusOk } from './model/use-git-status';
export { useRuntimeChip } from './model/use-runtime-chip';
export type { RuntimeChipState } from './model/use-runtime-chip';
export { useSessionPopoverShortcut } from './model/use-session-popover-shortcut';
// Exported because "running" is a distinction every reader of a fold has to make
// before it may say the word — the fold keeps terminal rows on purpose. The
// composer needs it to decide whether the subagents item has anything to say.
export { partitionSubagents } from './lib/fold-active-subagents';
// `lib/status-labels` is deliberately NOT re-exported: like `lib/model-menu-tiers`,
// it is the slice's own presentation rule, consumed only by the items in this
// folder. Publishing it would invite a caller outside the line to bound a value
// that has nothing to do with the line's width.
export { gitPromotionState, isUsageAbsorbed, useStatusBarPins } from './model/status-bar-registry';
export type { StatusBarItemKey, StatusPromotionContext } from './model/status-bar-registry';
export { useExtensionStatusItems } from './model/extension-status-items';
/**
 * The pure half of `useExtensionStatusItems`, for the extension seam tests.
 *
 * @internal Exported for testing.
 */
export { evaluateExtensionStatusItems } from './model/extension-status-items';
export { selectPromotedItems } from './model/promoted-items';
export { applyStatusBudget, isPhoneDensity, resolveStatusBudget } from './model/status-budget';
export type { StatusDensity } from './model/status-budget';
export { useStatusBudget } from './model/use-status-budget';
export { SessionInspector, SessionReadout } from './ui/SessionInspector';
export { useSessionDiagnostics } from './model/use-session-diagnostics';
// The model's name in the status line's words, for a surface naming the same model.
export { statusModelLabel } from './lib/status-labels';
export type { SessionDiagnostics, ActiveSubagent } from './model/session-diagnostics';
export { formatCost } from './lib/format-tokens';
