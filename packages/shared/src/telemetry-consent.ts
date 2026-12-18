/**
 * Environment kill switches and debug mode for outbound telemetry.
 *
 * DorkOS has several first-party outbound channels (marketplace install events,
 * the daily heartbeat, error reporting). Each is gated by its own config flag,
 * but an operator must also be able to force **every** channel off from the
 * environment, without editing config — the universal `DO_NOT_TRACK` convention
 * (see https://consoledonottrack.com / donottrack.sh) plus a scoped
 * `DORKOS_TELEMETRY_DISABLED` escape hatch.
 *
 * This module is the single source of truth for that logic so the server, the
 * CLI, and their tests all parse the flags identically. It is deliberately
 * pure: callers pass in an env-like record (`process.env` on the server via
 * `env.ts`, `process.env` directly in the CLI) and get booleans back. Precedence
 * is **env over config** — a kill switch always wins.
 *
 * A separate `DORKOS_TELEMETRY_DEBUG` flag makes the payload senders print the
 * exact JSON they would send to stderr instead of sending it, so a power user
 * can audit the wire format for themselves.
 *
 * @module telemetry-consent
 */

export {
  localeNeedsChoice,
  regionNeedsChoice,
  timeZoneNeedsChoice,
  type RegionSignals,
} from './telemetry-region.js';

/**
 * Environment variables that force every outbound telemetry channel off,
 * regardless of config. `DO_NOT_TRACK` is the cross-tool universal convention;
 * `DORKOS_TELEMETRY_DISABLED` is the DorkOS-scoped equivalent.
 */
export const TELEMETRY_DISABLE_ENV_VARS = ['DO_NOT_TRACK', 'DORKOS_TELEMETRY_DISABLED'] as const;

/**
 * What a child process DorkOS starts is told when telemetry is off: the
 * cross-tool convention, and Claude Code's own names for its telemetry and its
 * crash reports. Every agent runtime child gets them, and so does a person's
 * terminal, where they may run `claude` themselves (DOR-5052). What each
 * program does with them is up to that program.
 */
export const TELEMETRY_OFF_CHILD_ENV: Readonly<Record<string, string>> = {
  DO_NOT_TRACK: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
};

/**
 * Environment variable that switches the payload senders into debug mode: they
 * print the exact JSON payload to stderr instead of sending it over the network.
 */
export const TELEMETRY_DEBUG_ENV_VAR = 'DORKOS_TELEMETRY_DEBUG';

/**
 * A minimal env record: the string-keyed values this module reads. Both
 * `process.env` (`NodeJS.ProcessEnv`), a parsed env object (whose other fields
 * may be numbers or booleans) and a plain test object satisfy it; a value that
 * is not a string reads as off.
 */
export type TelemetryEnv = Readonly<Record<string, unknown>>;

/**
 * Whether an environment flag's raw value is "on". Follows the `donottrack.sh`
 * convention: `'1'` or `'true'` (case-insensitive, surrounding whitespace
 * trimmed) count as on; everything else — including `'0'`, `'false'`, the empty
 * string, unset, and any value that is not a string — counts as off. The
 * telemetry switches and the update-check switch (`DORKOS_UPDATE_CHECK_DISABLED`)
 * parse through here, so the server and the CLI agree on what "set" means.
 *
 * @param raw - The raw environment value, or `undefined` when unset.
 */
export function isEnvFlagOn(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

/**
 * Whether an environment kill switch (`DO_NOT_TRACK` or
 * `DORKOS_TELEMETRY_DISABLED`) forces all outbound telemetry off.
 *
 * @param env - The environment record to read (e.g. `process.env`).
 */
export function isTelemetryDisabledByEnv(env: TelemetryEnv): boolean {
  return TELEMETRY_DISABLE_ENV_VARS.some((name) => isEnvFlagOn(env[name]));
}

/**
 * Whether `DORKOS_TELEMETRY_DEBUG` is on — the payload senders should print the
 * exact JSON payload to stderr instead of sending it.
 *
 * @param env - The environment record to read (e.g. `process.env`).
 */
export function isTelemetryDebugEnabled(env: TelemetryEnv): boolean {
  return isEnvFlagOn(env[TELEMETRY_DEBUG_ENV_VAR]);
}

/**
 * Resolve the effective consent for one channel. An environment kill switch
 * beats config: when either disable var is on, the channel is off no matter what
 * config says. Otherwise the config value stands.
 *
 * @param configValue - The channel's config flag (e.g. `telemetry.heartbeat`).
 * @param env - The environment record to read (e.g. `process.env`).
 */
export function resolveTelemetryConsent(configValue: boolean, env: TelemetryEnv): boolean {
  if (isTelemetryDisabledByEnv(env)) return false;
  // Exactly `true`: anything a hand-edited file could hold instead reads as off.
  return configValue === true;
}

/**
 * The minimal telemetry-consent shape the Tier 1 send gate reads: whether the
 * user has answered a consent prompt, and the last DorkOS version whose first-run
 * notice this install saw.
 */
export interface Tier1GateConfig {
  /** `true` once the user has explicitly answered a consent prompt (either way). */
  userHasDecided: boolean;
  /** The version whose first-run notice was shown, or `null` if never shown. */
  lastPromptedVersion: string | null;
}

/**
 * Whether the notice-before-first-send gate is open for the Tier 1 channels
 * (heartbeat, install and usage; ADR 260713-143958). They default OFF and are
 * opt-in (ADR 260727-182651); on top of that, none may send **before** the
 * first-run notice has been shown (the Homebrew ordering rule), so this is a
 * second gate, not the only one. The gate is open when the
 * user has explicitly decided (`userHasDecided === true`) OR the first-run notice
 * has already been recorded (`lastPromptedVersion !== null`).
 *
 * This is an ADDITIONAL requirement on top of each channel's config flag and the
 * env kill switches: an effective Tier 1 send is
 * `resolveTelemetryConsent(flag, env) && hasTier1SendGate(config)`. Error
 * reporting is opt-in and does NOT use this gate.
 *
 * Centralized here so every Tier 1 sender (heartbeat, install, and future usage
 * counters) evaluates the gate identically.
 *
 * @param config - The telemetry consent state (`config.telemetry`).
 */
export function hasTier1SendGate(config: Tier1GateConfig | undefined | null): boolean {
  if (config == null) return false;
  return config.userHasDecided === true || config.lastPromptedVersion !== null;
}

/** The three anonymous, first-party channels a person answers once for (ADR 260727-181825). */
export const TIER1_CHANNELS = ['install', 'heartbeat', 'usage'] as const;

/** One of {@link TIER1_CHANNELS}. */
export type Tier1Channel = (typeof TIER1_CHANNELS)[number];

/**
 * The stored telemetry shape these helpers read. Loose on purpose: it is read
 * straight from a settings file a person may have written by hand, so nothing
 * in it is trusted to be the type the schema says.
 */
export interface Tier1ConsentConfig {
  userHasDecided?: unknown;
  install?: unknown;
  heartbeat?: unknown;
  usage?: unknown;
  /** The per-build default's shown marker, read by {@link readChannelNotice}. */
  channelNotice?: unknown;
  /** The account link's stored answer, read by {@link resolveAccountLinkConsent}. */
  linkAnalyticsToAccount?: unknown;
}

/**
 * Whether one Tier 1 channel may send, read from the person's answer and never
 * from a migration having run (DOR-4400).
 *
 * The channel is on only when the person has answered (`userHasDecided` is
 * exactly `true`), its flag is exactly `true`, and no env kill switch is set.
 * Anything else, including stored `true` flags in a file nobody answered for,
 * reads as off. Every Tier 1 sender (marketplace installs, the heartbeat,
 * usage events) reads its consent through here.
 *
 * The one exception is the per-build default (ADR 261122-133041): for an
 * install that never answered, {@link channelDefaultStandsIn} may stand in for
 * the answer. After any answer the stored flags alone decide, and a channel
 * with no stored value stays off. Without a `channelDefault`, or with `off`,
 * this is exactly the answer-only rule above.
 *
 * @param config - The stored telemetry block (`config.telemetry`), if any.
 * @param channel - Which channel is asking.
 * @param env - The environment record to read (e.g. `process.env`).
 * @param channelDefault - This build's {@link resolveChannelDefault}; leave out to read the answer alone.
 * @returns True when the channel may send.
 */
export function resolveTier1ChannelConsent(
  config: Tier1ConsentConfig | undefined | null,
  channel: Tier1Channel,
  env: TelemetryEnv,
  channelDefault?: ChannelDefault | null
): boolean {
  if (config == null) return false;
  if (config.userHasDecided !== true) {
    // Never answered: only the per-build default, once shown, stands in.
    return channelDefaultStandsIn(config, channelDefault) && !isTelemetryDisabledByEnv(env);
  }
  return resolveTelemetryConsent(config[channel] === true, env);
}

/**
 * The telemetry block as it is in force, for anything that shows it to a
 * person: when nobody has answered, the three Tier 1 channels read off,
 * whatever the file says, so a switch never shows "on" for a channel that
 * sends nothing (DOR-4400). Every other field is passed through unchanged.
 *
 * The per-build default, where it stands in, shows the three channels on,
 * because they are: env kill switches are not folded in here, as before.
 *
 * @param config - The stored telemetry block.
 * @param channelDefault - This build's {@link resolveChannelDefault}; leave out to read the answer alone.
 * @returns The same block, with the Tier 1 channels as they are in force when unanswered.
 */
export function effectiveTier1Telemetry<T extends Tier1ConsentConfig>(
  config: T,
  channelDefault?: ChannelDefault | null
): T {
  if (config.userHasDecided === true) return config;
  const on = channelDefaultStandsIn(config, channelDefault);
  return { ...config, install: on, heartbeat: on, usage: on };
}

/** The telemetry switches whose value in force can differ from the stored one. */
export const TELEMETRY_SWITCHES = [
  ...TIER1_CHANNELS,
  'errorReporting',
  'aiMetadata',
  'linkAnalyticsToAccount',
] as const;

/** One of {@link TELEMETRY_SWITCHES}. */
export type TelemetrySwitch = (typeof TELEMETRY_SWITCHES)[number];

/** The stored telemetry shape {@link effectiveTelemetrySwitches} reads; loose, like {@link Tier1ConsentConfig}. */
export interface TelemetrySwitchesConfig extends Tier1ConsentConfig {
  errorReporting?: unknown;
  aiMetadata?: unknown;
  linkAnalyticsToAccount?: unknown;
}

/**
 * Each telemetry switch as it is in force right now, for anything that reports
 * the switches to an agent or a person (DOR-4406).
 *
 * The three Tier 1 channels go through {@link resolveTier1ChannelConsent} (off
 * until a person has answered); the others through
 * {@link resolveTelemetryConsent}. Either way an env kill switch turns every
 * one off. The Tier 1 notice gate is left out: it holds back only the first
 * boot's sends, not the person's choice.
 *
 * With a `channelDefault`, the per-build default (ADR 261122-133041) counts too, and the
 * account link follows {@link resolveAccountLinkConsent}. Without them, or
 * with the switch off, this is the answer-only reading.
 *
 * @param config - The stored telemetry block (`config.telemetry`), if any.
 * @param env - The environment record to read (e.g. `process.env`).
 * @param channelDefault - This build's {@link resolveChannelDefault}; leave out to read the answer alone.
 * @returns One boolean per switch, true when that switch is on in force.
 */
export function effectiveTelemetrySwitches(
  config: TelemetrySwitchesConfig | undefined | null,
  env: TelemetryEnv,
  channelDefault?: ChannelDefault | null
): Record<TelemetrySwitch, boolean> {
  return {
    install: resolveTier1ChannelConsent(config, 'install', env, channelDefault),
    heartbeat: resolveTier1ChannelConsent(config, 'heartbeat', env, channelDefault),
    usage: resolveTier1ChannelConsent(config, 'usage', env, channelDefault),
    errorReporting: resolveTelemetryConsent(config?.errorReporting === true, env),
    aiMetadata: resolveTelemetryConsent(config?.aiMetadata === true, env),
    linkAnalyticsToAccount: resolveAccountLinkConsent(config, env, channelDefault),
  };
}

/**
 * The Tier 1 channels a person's FIRST answer turns off without naming them
 * (DOR-4400, Security M1).
 *
 * While nobody has answered, stored "on" flags read as off
 * ({@link resolveTier1ChannelConsent}) and are shown as off. The first write
 * that records an answer (`userHasDecided: true`) would otherwise bring every
 * flag it did not touch into force, so one crash-report switch could turn on
 * install, heartbeat and usage data nobody said yes to. This names those
 * channels so the same write stores them as `false`, which is what the person
 * was shown.
 *
 * @param stored - The telemetry block as it is stored before the write.
 * @param written - The telemetry part of the write; it may set other channels too.
 * @returns `false` for each Tier 1 channel to store off; empty when the write
 *   is not a first answer.
 */
export function tier1ChannelsSettledByFirstAnswer(
  stored: Tier1ConsentConfig | undefined | null,
  written: Readonly<Record<string, unknown>> | undefined | null
): Partial<Record<Tier1Channel, false>> {
  if (written == null || written.userHasDecided !== true) return {};
  if (stored != null && stored.userHasDecided === true) return {};
  const settled: Partial<Record<Tier1Channel, false>> = {};
  for (const channel of TIER1_CHANNELS) if (!(channel in written)) settled[channel] = false;
  return settled;
}

// ─── The per-build default (ADR 261122-133041) ──────────────────────────────

/**
 * THE switch for the per-build telemetry default (ADR 261122-133041), on since
 * DOR-4999. On, a stamped official build takes the default: `inform` outside
 * the gated regions, `choice` inside them. Set back to `false`, every helper
 * below answers as it did before the ADR: the Tier 1 channels and the account
 * link send only on a person's own answer, and the first-run card and notice
 * are the opt-in ones. Source builds are `off` either way.
 */
export const CHANNEL_DEFAULTS_ACTIVE: boolean = true;

/** The channels an official release workflow stamps a build with. */
export const BUILD_STAMP_CHANNELS = ['npm', 'desktop', 'docker'] as const;

/** One of {@link BUILD_STAMP_CHANNELS}. */
export type BuildStampChannel = (typeof BUILD_STAMP_CHANNELS)[number];

/**
 * The stamp each install kind (`lib/distribution` on the server) must carry
 * for the default to apply. Homebrew installs the published npm package, so
 * it agrees with the npm stamp. A Docker install needs the Docker stamp: the
 * official image is itself an npm install and carries the npm stamp too, which
 * is ignored there. `dev` and `unknown` have no entry, so they are always off.
 */
const STAMP_FOR_INSTALL_KIND: Readonly<Record<string, BuildStampChannel>> = {
  npm: 'npm',
  homebrew: 'npm',
  docker: 'docker',
  'desktop-mac': 'desktop',
  'desktop-windows': 'desktop',
};

/** What decides the per-build default for one server. */
export interface ChannelDefaultFacts {
  /** The install kind from the server's `lib/distribution` (`npm`, `docker`, `dev`, …). */
  readonly installKind: string;
  /** The channels of the official-release stamps this build carries. */
  readonly stamps: readonly string[];
  /** Whether the server's own locale or time zone needs the choice (`telemetry-region`). */
  readonly serverNeedsChoice: boolean;
  /**
   * Whether the operator turned the default off (`DORKOS_TELEMETRY_DEFAULT=off`
   * on the server). When true the default is `off` on any build.
   */
  readonly operatorDefaultOff?: boolean;
}

/**
 * The per-build default for one server:
 *
 * - `off`: the switch is off, the operator turned the default off, or no
 *   stamp agrees with the install kind (a source build, a local pack or image,
 *   a fork, `dev`, `unknown`, a mismatch). Nothing changes from today. `DORKOS_DISTRIBUTION` alone never
 *   gets past this: it sets the kind, never a stamp.
 * - `choice`: an official build whose server is in, or may be in, a gated
 *   region. The card is a real choice and nothing sends until a person says yes.
 * - `inform`: an official build outside the gated regions. Once the notice or
 *   card has been shown, it stands in for an answer.
 */
export type ChannelDefault = 'off' | 'choice' | 'inform';

/**
 * Decide the per-build default. The one place it is computed, and the one
 * place the switch is read: every other helper takes this result, so nothing
 * downstream can turn the default on by itself.
 *
 * @param facts - The install kind, the stamps and the server's region.
 * @param active - The switch. FOR TESTS ONLY: production code never passes it,
 *   so it is always {@link CHANNEL_DEFAULTS_ACTIVE}.
 */
export function resolveChannelDefault(
  facts: ChannelDefaultFacts | undefined | null,
  active: boolean = CHANNEL_DEFAULTS_ACTIVE
): ChannelDefault {
  if (facts == null || !active || facts.operatorDefaultOff === true) return 'off';
  const needed = Object.hasOwn(STAMP_FOR_INSTALL_KIND, facts.installKind)
    ? STAMP_FOR_INSTALL_KIND[facts.installKind]
    : undefined;
  if (needed === undefined || !facts.stamps.includes(needed)) return 'off';
  return facts.serverNeedsChoice ? 'choice' : 'inform';
}

/**
 * The record that the notice or card for the per-build default was shown
 * (`telemetry.channelNotice`). Only the server writes it, and no config door
 * can (`config-write-policy.ts` plus the refusal in `config-write.ts`).
 */
export interface ChannelNotice {
  /** The DorkOS version that showed it. */
  readonly version: string;
  /**
   * Whether it was the informing notice, shown outside the gated regions. Only
   * `true` stands in for an answer. Once a showing needed the choice it stays
   * `false`, so a browser in a gated region pauses sending until a button.
   */
  readonly informed: boolean;
  /** Whether the first-run card has rendered in a person's own app window. */
  readonly cardShown: boolean;
}

/**
 * Read a stored {@link ChannelNotice}, or `null` for anything else. Strict: the
 * file may have been edited by hand, and a malformed record must never stand
 * in for an answer.
 *
 * @param raw - The stored `telemetry.channelNotice`.
 */
export function readChannelNotice(raw: unknown): ChannelNotice | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.version !== 'string' || record.version === '') return null;
  if (typeof record.informed !== 'boolean' || typeof record.cardShown !== 'boolean') return null;
  return { version: record.version, informed: record.informed, cardShown: record.cardShown };
}

/**
 * Whether the per-build default stands in for an answer this install never
 * gave: never answered (`userHasDecided !== true`), an `inform` build, and the
 * informing notice or card recorded. Every Tier 1 channel and the account link
 * read it through the helpers below; nothing else should call it.
 *
 * @param config - The stored telemetry block.
 * @param channelDefault - This build's {@link resolveChannelDefault}; absent means `off`.
 */
export function channelDefaultStandsIn(
  config: Tier1ConsentConfig | undefined | null,
  channelDefault: ChannelDefault | undefined | null
): boolean {
  if (config == null || config.userHasDecided === true) return false;
  if (channelDefault !== 'inform') return false;
  return readChannelNotice(config.channelNotice)?.informed === true;
}

/**
 * Whether this install's anonymous id may be tied to its DorkOS account
 * (`telemetry.linkAnalyticsToAccount`, ADR 261122-133041 "Account link").
 *
 * There is no switch for it in the app (DOR-5008): the link follows usage
 * sharing, so turning usage off, or unlinking, is how a person stops it.
 *
 * - A stored `false` is an explicit no: an old default cannot be told from a
 *   deliberate no, and silently flipping a privacy opt-out costs more trust
 *   than it gains. The first-run card's "turn off" still writes it.
 * - A stored `true` (from the checkbox earlier versions had) links only while
 *   usage is on, read through {@link resolveTier1ChannelConsent}. No app
 *   control writes `true` any more.
 * - With no stored value, on an official build (`channelDefault` other than
 *   `off`), linking follows the usage channel too. Elsewhere no stored value
 *   is a no: a source build links only on an old stored `true`.
 * - An env kill switch turns it off, always.
 *
 * New installs store no value (the schema seeds none since DOR-4999 part 2);
 * every earlier install keeps the value it stored, `false` included.
 *
 * @param config - The stored telemetry block.
 * @param env - The environment record to read.
 * @param channelDefault - This build's {@link resolveChannelDefault}; leave out to read the stored answer alone.
 */
export function resolveAccountLinkConsent(
  config: Tier1ConsentConfig | undefined | null,
  env: TelemetryEnv,
  channelDefault?: ChannelDefault | null
): boolean {
  if (config == null || isTelemetryDisabledByEnv(env)) return false;
  const stored = config.linkAnalyticsToAccount;
  if (stored === false) return false;
  if (stored !== true && (channelDefault == null || channelDefault === 'off')) return false;
  return resolveTier1ChannelConsent(config, 'usage', env, channelDefault);
}
