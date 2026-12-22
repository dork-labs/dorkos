/**
 * Settings feature — user preferences dialog (theme, font, notifications).
 *
 * @module features/settings
 */
// Loaded the first time it is wanted, not with the app (DOR-2901).
export { SettingsDialog } from './ui/lazy/settings-dialog';
export { TunnelDialog } from './ui/TunnelDialog';
// The Preferences tab on its own. Its "Replay setup" control has to close the
// dialog it sits in, and only `DialogHost` (widgets) decides that a dialog is
// open — so the test that proves it lives up there and needs this export.
export { PreferencesTab } from './ui/tabs/PreferencesTab';
export { ServerRestartOverlay } from './ui/ServerRestartOverlay';
// Shown on its own in the Dev Playground's Keep Awake showcase.
export { SleepSettings } from './ui/tools/SleepSettings';
// Shown on its own in the Dev Playground: it draws only inside the desktop app.
export { NetworkSection } from './ui/network/NetworkSection';
// Shown in the Dev Playground with its Advanced section in every state (DOR-5000).
export { PrivacyTab } from './ui/PrivacyTab';
export { ForgetInstallCard } from './ui/privacy/ForgetInstallCard';
export { AdvancedTelemetrySection } from './ui/privacy/AdvancedTelemetrySection';
export { AddDestinationForm } from './ui/privacy/AddDestinationForm';
export { TerminalCommandTab } from './ui/terminal-command/TerminalCommandTab';

// The Runtimes tab, in the pieces the dev playground renders. Every one of them
// is props-only or owns its own read, which is what the redesign bought: the
// card stack can be shown in states a running server would have to be coaxed
// into (spec `runtimes-settings-redesign`, design decision 7).
export { RuntimeCardView } from './ui/runtimes/RuntimeCardView';
export type { RuntimeCardViewProps } from './ui/runtimes/RuntimeCardView';
export { buildRuntimeCardSummary } from './ui/runtimes/RuntimeCardSummary';
export { GlobalTrustRow } from './ui/runtimes/GlobalTrustRow';
export type { GlobalTrustRowRuntime } from './ui/runtimes/GlobalTrustRow';
export { TrustRow } from './ui/runtimes/rows/TrustRow';
export { ClaudeAccountsSection } from './ui/runtimes/sections/ClaudeAccountsSection';
export { MainSignInCard } from './ui/runtimes/MainSignInCard';
export { PowerSourceSectionView } from './ui/runtimes/sections/PowerSourceSection';
export { ExecutionExceptionsStrip } from './ui/runtimes/ExecutionExceptionsStrip';
// The one trust-stop write path, exported so a widget (the
// Control Center) can drive the same global dial through the same contract
// Settings does — a widget importing a feature hook is the allowed direction.
export { useTrustStopWrites } from './model/use-trust-stop-writes';
export type { TrustStopWrites } from './model/use-trust-stop-writes';

export { SigninPolicySection } from './ui/runtimes/SigninPolicySection';
