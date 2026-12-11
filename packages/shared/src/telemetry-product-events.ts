/**
 * Property schemas for the core product events (DOR-5002, analytics plan §7):
 * lifecycle, onboarding and reliability; agents, rooms and chats, connections,
 * and schedules.
 *
 * Every value is a closed enum, a boolean or a plain `x.y.z` version: never an
 * id, a name, a path, a message or free text. The usage union in
 * `./telemetry-events` wires each schema to its event name, and the registry
 * in `./telemetry-registry` says when and why each one is sent.
 *
 * Pure Zod, so it runs in the browser, on the server and on the Edge.
 *
 * @module telemetry-product-events
 */
import { z } from 'zod';

import { COUNT_BUCKETS, DURATION_BUCKETS } from './telemetry-buckets.js';

/**
 * A plain release version, `x.y.z`, matched whole: no `v` prefix, no
 * pre-release or build tag. With no `m` flag, JavaScript's `$` matches only at
 * the very end, so a trailing newline fails too.
 */
export const TELEMETRY_SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;

/** A version string as a usage event may carry it. */
const SemverSchema = z.string().max(32).regex(TELEMETRY_SEMVER_PATTERN);

/**
 * The agent runtimes a usage event may name. Anything else (a test runtime, a
 * runtime added later) is not sent.
 */
export const TELEMETRY_RUNTIMES = ['claude-code', 'codex', 'opencode', 'doe'] as const;

/** One of {@link TELEMETRY_RUNTIMES}. */
export type TelemetryRuntime = (typeof TELEMETRY_RUNTIMES)[number];

/**
 * Whether a runtime type is one a usage event may name.
 *
 * @param runtime - The runtime type, as the server knows it.
 */
export function isTelemetryRuntime(runtime: string): runtime is TelemetryRuntime {
  return (TELEMETRY_RUNTIMES as readonly string[]).includes(runtime);
}

/** How a DorkOS install was put on the computer, as `app_updated` names it. */
export const TELEMETRY_INSTALL_CHANNELS = [
  'desktop',
  'npm',
  'homebrew',
  'docker',
  'other',
] as const;

/** Properties for `app_updated`: the version before, the version now, and the install kind. */
export const AppUpdatedProperties = z.strictObject({
  from: SemverSchema,
  to: SemverSchema,
  channel: z.enum(TELEMETRY_INSTALL_CHANNELS),
});

/**
 * The first-run steps `onboarding_step_completed` may name. A fixed list
 * here, not the settings enum, so a new step changes what is sent only when
 * this list changes too.
 */
export const TELEMETRY_ONBOARDING_STEPS = [
  'welcome',
  'power',
  'meet-dorkbot',
  'profile',
  'discovery',
] as const;

/** Properties for `onboarding_step_completed`: which step. */
export const OnboardingStepCompletedProperties = z.strictObject({
  step: z.enum(TELEMETRY_ONBOARDING_STEPS),
});

/** Properties for `onboarding_completed`: none. */
export const OnboardingCompletedProperties = z.strictObject({});

/** Where a person turned sharing on. */
export const TELEMETRY_CHOICE_SURFACES = ['card', 'settings', 'cli'] as const;

/** One of {@link TELEMETRY_CHOICE_SURFACES}. */
export type TelemetryChoiceSurface = (typeof TELEMETRY_CHOICE_SURFACES)[number];

/**
 * Properties for `telemetry_choice_made`, sent only when sharing is turned on.
 * `regionGated` says whether the build asked for an explicit choice first; it
 * never says which region.
 */
export const TelemetryChoiceMadeProperties = z.strictObject({
  surface: z.enum(TELEMETRY_CHOICE_SURFACES),
  regionGated: z.boolean(),
});

/**
 * Why the server is running again: a restart someone asked for, or a previous
 * run that ended without shutting down. Deliberately small.
 */
export const TELEMETRY_RESTART_REASONS = ['requested', 'unclean'] as const;

/** Properties for `server_restarted`: why. */
export const ServerRestartedProperties = z.strictObject({
  reason: z.enum(TELEMETRY_RESTART_REASONS),
});

/**
 * The file, beside `config.json`, where `dorkos telemetry enable` leaves a
 * note that sharing was turned on from the command line. The server reads it
 * once, on the next start with sharing on, and removes it.
 */
export const TELEMETRY_CLI_CHOICE_FILENAME = 'telemetry-cli-choice.json';

// --- Agents ------------------------------------------------------------------

/**
 * The built-in agent templates `agent_created` may name. A marketplace or
 * custom template is `custom`; a new built-in is `custom` until it is added here.
 */
export const TELEMETRY_AGENT_TEMPLATES = [
  'blank',
  'nextjs',
  'vite-react',
  'express',
  'fastapi',
  'ts-library',
  'cli-tool',
  'custom',
] as const;

/** One of {@link TELEMETRY_AGENT_TEMPLATES}. */
export type TelemetryAgentTemplate = (typeof TELEMETRY_AGENT_TEMPLATES)[number];

/** Properties for `agent_created`: which kind of template, and which runtime. */
export const AgentCreatedProperties = z.strictObject({
  template: z.enum(TELEMETRY_AGENT_TEMPLATES),
  runtime: z.enum(TELEMETRY_RUNTIMES),
});

/** Properties for `agent_paused`: none. */
export const AgentPausedProperties = z.strictObject({});

/** How much a request an agent asks a person to approve can do: its capability tier. */
export const TELEMETRY_APPROVAL_KINDS = ['observe', 'act', 'destructive'] as const;

/** Properties for `agent_approval_requested`: what kind of request. */
export const AgentApprovalRequestedProperties = z.strictObject({
  kind: z.enum(TELEMETRY_APPROVAL_KINDS),
});

/** How a request for approval ended. */
export const TELEMETRY_APPROVAL_OUTCOMES = ['allow', 'deny', 'expired'] as const;

/** Properties for `agent_approval_answered`: the answer, and roughly how long it took. */
export const AgentApprovalAnsweredProperties = z.strictObject({
  outcome: z.enum(TELEMETRY_APPROVAL_OUTCOMES),
  latency: z.enum(DURATION_BUCKETS),
});

// --- Rooms and chats ---------------------------------------------------------

/** What kind of chat started: one-on-one, in a room, a spin-off, or a scheduled run. */
export const TELEMETRY_CHAT_KINDS = ['direct', 'room', 'spin-off', 'task'] as const;

/** One of {@link TELEMETRY_CHAT_KINDS}. */
export type TelemetryChatKind = (typeof TELEMETRY_CHAT_KINDS)[number];

/** Properties for `chat_opened`: which kind of chat. */
export const ChatOpenedProperties = z.strictObject({
  kind: z.enum(TELEMETRY_CHAT_KINDS),
});

/** Properties for `room_created`: roughly how many members it starts with. */
export const RoomCreatedProperties = z.strictObject({
  members: z.enum(COUNT_BUCKETS),
});

/** Who sent a room message: a person in the app, an agent, or a person in a chat app. */
export const TELEMETRY_MESSAGE_SURFACES = ['app', 'agent', 'chat-app'] as const;

/** One of {@link TELEMETRY_MESSAGE_SURFACES}. */
export type TelemetryMessageSurface = (typeof TELEMETRY_MESSAGE_SURFACES)[number];

/** Properties for `message_sent`: where it was sent from, and whether it carried a file. */
export const MessageSentProperties = z.strictObject({
  surface: z.enum(TELEMETRY_MESSAGE_SURFACES),
  hasAttachment: z.boolean(),
});

// --- Connections -------------------------------------------------------------

/**
 * The apps `connection_granted` may name: the popular apps DorkOS always
 * lists. A fixed list, never a provider's own id read at runtime; any other app
 * is `other`.
 */
export const TELEMETRY_CONNECTION_APPS = [
  'gmail',
  'outlook',
  'googlecalendar',
  'slack',
  'telegram',
  'notion',
  'googledocs',
  'googlesheets',
  'airtable',
  'googledrive',
  'dropbox',
  'github',
  'linear',
  'jira',
  'asana',
  'todoist',
  'hubspot',
  'webhook',
  'other',
] as const;

/** One of {@link TELEMETRY_CONNECTION_APPS}. */
export type TelemetryConnectionApp = (typeof TELEMETRY_CONNECTION_APPS)[number];

/**
 * The app a connection is for, as `connection_granted` names it: the app's own
 * entry when it is on the fixed list, otherwise `other`.
 *
 * @param service - The service id, as the connection records it.
 */
export function telemetryConnectionApp(service: string): TelemetryConnectionApp {
  const known = (TELEMETRY_CONNECTION_APPS as readonly string[]).includes(service);
  return known && service !== 'other' ? (service as TelemetryConnectionApp) : 'other';
}

/** Properties for `connection_granted`: which app, and how much an agent may do there. */
export const ConnectionGrantedProperties = z.strictObject({
  app: z.enum(TELEMETRY_CONNECTION_APPS),
  level: z.enum(['read', 'read-write']),
});

/** Properties for `connection_removed`: none. */
export const ConnectionRemovedProperties = z.strictObject({});

/** Where an MCP server was added: for every agent, from a project, or for one agent. */
export const TELEMETRY_MCP_SCOPES = ['user', 'project', 'local'] as const;

/** Properties for `mcp_server_added`: its scope. */
export const McpServerAddedProperties = z.strictObject({
  scope: z.enum(TELEMETRY_MCP_SCOPES),
});

/** Properties for `extension_installed`: from the marketplace, or built here. */
export const ExtensionInstalledProperties = z.strictObject({
  source: z.enum(['marketplace', 'local']),
});

// --- Schedules ---------------------------------------------------------------

/**
 * How often a schedule runs, roughly. `manual` has no repeat and runs when
 * asked; `other` is any other pattern.
 */
export const TELEMETRY_SCHEDULE_CADENCES = [
  'manual',
  'minutes',
  'hourly',
  'daily',
  'weekly',
  'monthly',
  'other',
] as const;

/** One of {@link TELEMETRY_SCHEDULE_CADENCES}. */
export type TelemetryScheduleCadence = (typeof TELEMETRY_SCHEDULE_CADENCES)[number];

/** Properties for `schedule_created`: roughly how often, and whose it is. */
export const ScheduleCreatedProperties = z.strictObject({
  cadence: z.enum(TELEMETRY_SCHEDULE_CADENCES),
  target: z.enum(['global', 'agent']),
});

/** How a scheduled run ended. Small on purpose. */
export const TELEMETRY_RUN_OUTCOMES = [
  'completed',
  'failed',
  'cancelled',
  'skipped',
  'needs_attention',
] as const;

/** Properties for `schedule_run_completed`: how it ended, and roughly how long it took. */
export const ScheduleRunCompletedProperties = z.strictObject({
  outcome: z.enum(TELEMETRY_RUN_OUTCOMES),
  duration: z.enum(DURATION_BUCKETS),
});

// --- Agent turns -------------------------------------------------------------

// `agent_turn_completed` (DOR-5004): its schema, its fixed tables and the pure
// record builder live in their own module, re-exported here.
export * from './telemetry-turn-usage.js';
