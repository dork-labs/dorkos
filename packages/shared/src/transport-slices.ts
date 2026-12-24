/**
 * The slices of the {@link Transport} port kept in modules of their own (rooms,
 * community connections, remote communities, agents' promises, to-dos, heartbeats, the first
 * run, message history, held connected-app actions, undoing an agent's access change, a hub's linked computers,
 * a canvas document's route controls, a space's docs, a person's signed-in
 * devices, an account's automatic moves, the agents waiting on an account, a framed page's script decision, an
 * agent's level, undoing an agent's task mode, global MCP servers, the shell
 * check, sending another chat's queued message now, the load gate's waiting line, the database
 * backups, what a `dork:` link opens, the work graph's reads, a chat continued on another runtime, an agent’s memory tidy, the agents a person made, the trusted sources), joined here so `transport.ts` extends one name. Nothing consuming
 * the port sees a difference.
 *
 * @module shared/transport-slices
 */
import type { ClaudeSigninPolicyTransport } from './runtime-connect.js';
import type { FileSaveRecoveryTransport } from './file-save/recovery-transport.js';
import type { RoomTransport } from './transport-rooms.js';
import type { CommunityConnectionTransport } from './community-connections.js';
import type { RemoteCommunityTransport } from './community-views.js';
import type { TodoPromiseTransport } from './transport-todo-promises.js';
import type { TodoTransport } from './transport-todos.js';
import type { WorkQueueTransport } from './transport-work-queue.js';
import type { ActivityTransport } from './transport-activity.js';
import type { AgentPauseTransport } from './transport-agent-pause.js';
import type { HeartbeatTransport } from './transport-heartbeats.js';
import type { FeedbackTransport } from './transport-feedback.js';
import type { UpdateNoticesTransport } from './transport-update-notices.js';
import type { PackageUndoTransport } from './transport-package-undo.js';
import type { RemoteAccessTransport } from './transport-remote-access.js';
import type { ComputerTransport } from './transport-computers.js';
import type { LocalBrowserTransport } from './transport-local-browser.js';
import type { OnboardingTransport } from './transport-onboarding.js';
import type { HistoryTransport } from './transport-history.js';
import type { ConnectorHoldTransport } from './transport-connector-holds.js';
import type { ConnectorAccessChangeTransport } from './transport-connector-access-changes.js';
import type { MiniAppAccessTransport } from './transport-mini-app-access.js';
import type { ExtensionRestartTransport } from './transport-extension-restarts.js';
import type { HubComputersTransport, SessionRelayTransport } from './transport-hub.js';
import type { SignInLandingTransport } from './transport-sign-in-landing.js';
import type { CanvasDocRouteTransport } from './transport-canvas-doc-routes.js';
import type { SignedInDevicesTransport } from './signed-in-devices.js';
import type { DocLinksTransport } from './transport-doc-links.js';
import type { AccountAutoMoveTransport } from './transport-account-auto-move.js';
import type { AccountWaitsTransport } from './transport-account-waits.js';
import type { FrameBridgeTransport } from './transport-frame-bridge.js';
import type { AgentLevelTransport } from './transport-agent-level.js';
import type { OutsideTextTransport } from './transport-outside-text.js';
import type { TrustedSourcesTransport } from './transport-trusted-sources.js';
import type { AgentInstructionsTransport } from './transport-agent-instructions.js';
import type { ApprovalTransport } from './transport-approvals.js';
import type { TaskModeUndoTransport, TaskRunPageTransport } from './transport-task-mode.js';
import type { GlobalMcpTransport } from './transport-global-mcp.js';
import type { PagesTransport } from './transport-pages.js';
import type { ProgramsTransport } from './transport-programs.js';
import type { SendPolicyTransport } from './transport-send-policy.js';
import type { ShellCheckTransport } from './transport-shell-check.js';
import type { TelemetryCardTransport } from './transport-telemetry-card.js';
import type { TelemetryDestinationsTransport } from './transport-telemetry-destinations.js';
import type { TelemetryForgetTransport } from './transport-telemetry-forget.js';
import type { TelemetryAccountLinkTransport } from './transport-telemetry-account-link.js';
import type { LoadGateTransport } from './transport-load-gate.js';
import type { WakesTransport } from './transport-wakes.js';
import type { QueuedChatTransport } from './transport-queued-chat.js';
import type { ConnectorSpendingTransport } from './transport-connector-spending.js';
import type { ConnectorWritesBackTransport } from './transport-connector-writes-back.js';
import type { ConnectorAgentAllowanceTransport } from './transport-connector-agent-allowances.js';
import type { BackupsTransport } from './transport-backups.js';
import type { SessionLocationTransport } from './transport-session-locations.js';
import type { DorkLinkTransport } from './transport-dork-links.js';
import type { WorkGraphTransport } from './transport-work-graph.js';
import type { BackgroundTaskTransport } from './transport-background-tasks.js';
import type { ChatLinkTransport } from './transport-chat-links.js';
import type { MemoryTidyTransport } from './transport-memory-tidy.js';
import type { OwnerMadeTransport } from './transport-owner-made.js';

/** Every Transport slice declared outside `transport.ts`. */
export interface TransportSlices
  extends
    ClaudeSigninPolicyTransport,
    BackgroundTaskTransport,
    ApprovalTransport,
    FileSaveRecoveryTransport,
    RoomTransport,
    CommunityConnectionTransport,
    RemoteCommunityTransport,
    TodoPromiseTransport,
    TodoTransport,
    WorkQueueTransport,
    ActivityTransport,
    AgentPauseTransport,
    HeartbeatTransport,
    FeedbackTransport,
    UpdateNoticesTransport,
    PackageUndoTransport,
    RemoteAccessTransport,
    OnboardingTransport,
    ComputerTransport,
    LocalBrowserTransport,
    HistoryTransport,
    ConnectorHoldTransport,
    ConnectorAccessChangeTransport,
    MiniAppAccessTransport,
    ExtensionRestartTransport,
    HubComputersTransport,
    SessionRelayTransport,
    SignInLandingTransport,
    CanvasDocRouteTransport,
    SignedInDevicesTransport,
    DocLinksTransport,
    AccountAutoMoveTransport,
    AccountWaitsTransport,
    FrameBridgeTransport,
    AgentLevelTransport,
    OutsideTextTransport,
    TrustedSourcesTransport,
    AgentInstructionsTransport,
    TaskModeUndoTransport,
    TaskRunPageTransport,
    GlobalMcpTransport,
    ProgramsTransport,
    SendPolicyTransport,
    PagesTransport,
    ShellCheckTransport,
    TelemetryCardTransport,
    TelemetryDestinationsTransport,
    TelemetryForgetTransport,
    TelemetryAccountLinkTransport,
    LoadGateTransport,
    QueuedChatTransport,
    ConnectorSpendingTransport,
    ConnectorWritesBackTransport,
    ConnectorAgentAllowanceTransport,
    BackupsTransport,
    SessionLocationTransport,
    DorkLinkTransport,
    WorkGraphTransport,
    ChatLinkTransport,
    MemoryTidyTransport,
    WakesTransport,
    OwnerMadeTransport {}
