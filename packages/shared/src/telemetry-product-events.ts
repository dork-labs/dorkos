/**
 * Property schemas for the core product events (DOR-5002, analytics plan §7):
 * lifecycle, onboarding and reliability.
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
