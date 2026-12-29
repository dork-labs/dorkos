/**
 * The notification kinds declared beside their emitters rather than inline in
 * `notification-registry.ts`, joined in one place so the registry reads them
 * as one spread and one payload type.
 *
 * - `connector-hold-notifications.ts`: an agent's held irreversible action in
 *   a connected app (DOR-2739).
 * - `web-device-notifications.ts`: a new browser used chat from the web here
 *   (DOR-2946).
 * - `core/sign-in-notices/sign-in-check-notifications.ts`: a passkey or authenticator app was added
 *   to the owner's account, or removed from it (DOR-3647).
 * - `community-notifications.ts`: a space's teammates reached their monthly
 *   limit, or it was changed (DOR-2956).
 * - `account-signin-notifications.ts`: a Claude folder's sign-in is new or
 *   changed (DOR-3245).
 * - `browser-handoff-notifications.ts`: an agent handed a person the Agent browser
 *   (DOR-3218).
 * - `shell-check-notifications.ts`: the check on agents' shell commands can't
 *   start (DOR-3300).
 * - `connectors/spending/spending-notifications.ts`: the monthly spend limit on paid app actions
 *   (DOR-4204 PR 2).
 * - `conversations/chat-messages/report-undelivered-notice.ts`: a spin-off report
 *   never reached its parent chat (DOR-3561).
 * - `todos/notice/todo-change-notifications.ts`: an agent moved or dropped a promise it
 *   made to a person (DOR-3034).
 * - `secret-file-notifications.ts`: an agent's folder allow list is too long for its approval card (DOR-4455).
 * - `extensions/isolation/notices/extension-stopped-notice.ts`: an extension that runs
 *   separately stopped on its own (DOR-4785).
 * - `emitters/install-id-missing.ts`: the install's id file is missing after agents
 *   were folded from it, so some agents and connections are paused (DOR-5604).
 *
 * @module services/notifications/declared-entries
 */

import {
  REMOTE_STEP_UP_ENTRIES,
  type RemoteStepUpPayloads,
} from './emitters/remote-step-up-notifications.js';
import {
  CONNECTOR_HOLD_ENTRIES,
  type ConnectorHoldPayloads,
} from './connector-hold-notifications.js';
import {
  COMMUNITY_NOTIFICATION_ENTRIES,
  COMMUNITY_NOTIFICATION_KINDS,
  type CommunityNotificationPayloads,
} from './community-notifications.js';
import { WEB_DEVICE_ENTRIES, type WebDevicePayloads } from './web-device-notifications.js';
import {
  COMPUTER_NOTICE_ENTRIES,
  type ComputerNoticePayloads,
} from './emitters/computer-notices.js';
import {
  SIGN_IN_CHECK_ENTRIES,
  type SignInCheckPayloads,
} from '../core/sign-in-notices/sign-in-check-notifications.js';
import {
  SPENDING_ENTRIES,
  SPENDING_NOTIFICATION_KINDS,
  type SpendingPayloads,
} from '../connectors/spending/spending-notifications.js';
import {
  FOLDER_RULES_TOO_LONG_ENTRIES,
  SECRET_FILE_ENTRIES,
  type FolderRulesTooLongPayloads,
  type SecretFilePayloads,
} from './secret-file-notifications.js';
import {
  ACCOUNT_SIGNIN_ENTRIES,
  type AccountSigninPayloads,
} from './account-signin-notifications.js';
import { SHELL_CHECK_ENTRIES, type ShellCheckPayloads } from './shell-check-notifications.js';
import {
  REPORT_UNDELIVERED_ENTRIES,
  type ReportUndeliveredPayloads,
} from '../conversations/chat-messages/report-undelivered-notice.js';

import {
  TODO_CHANGE_ENTRIES,
  type TodoChangePayloads,
} from '../todos/notice/todo-change-notifications.js';
import {
  BROWSER_HANDOFF_ENTRIES,
  type BrowserHandoffPayloads,
} from './browser-handoff-notifications.js';
import {
  COMPOSIO_WRITE_NOTICE_ENTRIES,
  type ComposioWriteNoticePayloads,
} from './emitters/composio-write-notice.js';
import { ACCESS_CHANGE_ENTRIES, type AccessChangePayloads } from './access-change-notifications.js';
import {
  MCP_TOOL_ADDED_ENTRIES,
  type McpToolAddedPayloads,
} from '../mesh/global-mcp/global-mcp-tool-added-notice.js';
import {
  MCP_RESERVED_NAME_ENTRIES,
  type McpReservedNamePayloads,
} from '../mesh/global-mcp/global-mcp-reserved-name-notice.js';
import {
  PROGRAM_CARRIED_OVER_ENTRIES,
  type ProgramCarriedOverPayloads,
} from './emitters/programs/program-carried-over.js';
import {
  PROGRAM_FILES_ENTRIES,
  type ProgramFilesPayloads,
} from './emitters/programs/program-files.js';
import {
  EXTENSION_STOPPED_ENTRIES,
  type ExtensionStoppedPayloads,
} from '../extensions/isolation/notices/extension-stopped-notice.js';
import {
  INSTALL_ID_MISSING_ENTRIES,
  type InstallIdMissingPayloads,
} from './emitters/install-id-missing.js';
import {
  MARKETPLACE_UPDATE_ENTRIES,
  type MarketplaceUpdatePayloads,
} from './emitters/marketplace/update-notices.js';
import {
  RESTART_NOTICE_ENTRIES,
  WAKE_NOT_DELIVERED_ENTRIES,
  WORK_NOT_STARTED_ENTRIES,
  type RestartNoticePayloads,
  type WakeNotDeliveredPayloads,
  type WorkNotStartedPayloads,
} from '../runs/effects/notice-kinds.js';

/** The payloads of every declared kind, joined into `NotificationPayloads`. */
export interface DeclaredPayloads
  extends
    RemoteStepUpPayloads,
    ConnectorHoldPayloads,
    WebDevicePayloads,
    ComputerNoticePayloads,
    SignInCheckPayloads,
    CommunityNotificationPayloads,
    SecretFilePayloads,
    AccountSigninPayloads,
    BrowserHandoffPayloads,
    ShellCheckPayloads,
    ReportUndeliveredPayloads,
    AccessChangePayloads,
    ComposioWriteNoticePayloads,
    McpToolAddedPayloads,
    McpReservedNamePayloads,
    TodoChangePayloads,
    FolderRulesTooLongPayloads,
    ProgramCarriedOverPayloads,
    ProgramFilesPayloads,
    ExtensionStoppedPayloads,
    WorkNotStartedPayloads,
    RestartNoticePayloads,
    WakeNotDeliveredPayloads,
    InstallIdMissingPayloads,
    MarketplaceUpdatePayloads,
    SpendingPayloads {}

/** Every declared entry, spread into the registry's `ENTRIES`. */
export const DECLARED_ENTRIES = {
  ...REMOTE_STEP_UP_ENTRIES,
  ...CONNECTOR_HOLD_ENTRIES,
  ...WEB_DEVICE_ENTRIES,
  ...COMPUTER_NOTICE_ENTRIES,
  ...SIGN_IN_CHECK_ENTRIES,
  ...COMMUNITY_NOTIFICATION_ENTRIES,
  ...SECRET_FILE_ENTRIES,
  ...ACCOUNT_SIGNIN_ENTRIES,
  ...BROWSER_HANDOFF_ENTRIES,
  ...SHELL_CHECK_ENTRIES,
  ...REPORT_UNDELIVERED_ENTRIES,
  ...ACCESS_CHANGE_ENTRIES,
  ...COMPOSIO_WRITE_NOTICE_ENTRIES,
  ...MCP_TOOL_ADDED_ENTRIES,
  ...MCP_RESERVED_NAME_ENTRIES,
  ...TODO_CHANGE_ENTRIES,
  ...FOLDER_RULES_TOO_LONG_ENTRIES,
  ...PROGRAM_CARRIED_OVER_ENTRIES,
  ...PROGRAM_FILES_ENTRIES,
  ...EXTENSION_STOPPED_ENTRIES,
  ...WORK_NOT_STARTED_ENTRIES,
  ...RESTART_NOTICE_ENTRIES,
  ...WAKE_NOT_DELIVERED_ENTRIES,
  ...INSTALL_ID_MISSING_ENTRIES,
  ...MARKETPLACE_UPDATE_ENTRIES,
  ...SPENDING_ENTRIES,
};

/**
 * The declared kinds that something raises today, joined into the registry's
 * `WIRED_NOTIFICATION_KINDS`.
 */
export const DECLARED_WIRED_KINDS = [
  'step-up.remote-refused',
  ...COMMUNITY_NOTIFICATION_KINDS,
  'connector.destructive_pending',
  'connector.destructive_executed',
  'web.new_device',
  'computer.duplicate',
  'signin.check_added',
  'signin.check_removed',
  'agent.secret_files',
  'account.signin_review',
  'browser.handoff',
  'shell.check_down',
  'report.undelivered',
  'connector.access_narrowed',
  'connector.write_available',
  'mcp-server.tool_added',
  'mcp-server.reserved_name',
  'todo.changed',
  'agent.folder_rules_too_long',
  'program.carried_over',
  'program.files_unset',
  'program.own_chats_files',
  'extension.stopped',
  'extension.work_not_started',
  'turn.restarted',
  'wake.expired',
  'install.id_missing',
  'marketplace.security_update',
  'marketplace.updates_available',
  ...SPENDING_NOTIFICATION_KINDS,
] as const;

/** The notices about programs that stand until their owner sets each one, and record both ends. */
export type ProgramStandingKind = 'program.carried_over' | 'program.files_unset';
