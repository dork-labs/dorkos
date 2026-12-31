/**
 * This server's facts for the per-build telemetry default (ADR 261122-133041),
 * gathered in one place so every sender and every display reads the same ones.
 *
 * The decision itself is not made here: `resolveChannelDefault` and the
 * consent helpers in `@dorkos/shared/telemetry-consent` make it, behind the
 * switch `CHANNEL_DEFAULTS_ACTIVE` there. This module only reads:
 *
 * - the install kind, from `lib/distribution` (a server running from source
 *   is `dev`, whatever it inherited);
 * - the official-release stamps beside the bundle, from
 *   `lib/distribution/build-stamp`;
 * - the server's own region signals: its time zone, and its locale from
 *   `LC_ALL`, `LC_MESSAGES` or `LANG`, falling back to the locale the process
 *   runs with. Never an IP lookup.
 * - the operator's override, `DORKOS_TELEMETRY_DEFAULT=off`, which turns the
 *   default off on any build. Only `off` is honoured.
 *
 * Every input is fixed for the life of the process, so it is read once.
 *
 * @module lib/distribution/channel-default
 */
import {
  channelDefaultForInstall,
  channelsStoredOff,
  channelValuesAreOldDefaults,
  effectiveTier1Telemetry,
  isTelemetryDisabledByEnv,
  regionNeedsChoice,
  resolveChannelDefault,
  type ChannelDefault,
  type ChannelDefaultFacts,
  type RegionSignals,
  type TelemetryEnv,
  type Tier1Channel,
  type Tier1ConsentConfig,
} from '@dorkos/shared/telemetry-consent';

import { env } from '../../env.js';
import { logger } from '../logger.js';
import { currentDistribution } from './index.js';
import { currentBuildStamps } from './build-stamp.js';

/**
 * This server's own locale and time zone.
 *
 * The locale is the first non-empty of `LC_ALL`, `LC_MESSAGES` and `LANG`, the
 * order POSIX reads them in, so `C` and `POSIX` are seen as written. With none
 * set it falls back to `DORKOS_SYSTEM_LOCALE`, the operating system's locale the
 * desktop shell hands down (an app opened from Finder inherits no `LANG`).
 * With none of the four it is unknown, which needs the choice: the locale Node
 * formats with then is ICU's own default (`en-US`), a guess, not a signal.
 *
 * @param locales - The locale variables; this server's own by default.
 * @param timeZone - The time zone; this process's own by default.
 */
export function serverRegionSignals(
  locales: Readonly<
    Partial<Record<'LC_ALL' | 'LC_MESSAGES' | 'LANG' | 'DORKOS_SYSTEM_LOCALE', string>>
  > = env,
  timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone
): RegionSignals {
  const fromEnv = [
    locales.LC_ALL,
    locales.LC_MESSAGES,
    locales.LANG,
    locales.DORKOS_SYSTEM_LOCALE,
  ].find((value) => typeof value === 'string' && value.trim() !== '');
  return { timeZone, locale: fromEnv ?? null };
}

/**
 * Whether the operator turned the per-build default off. Only `off` (any case,
 * spaces trimmed) counts. Any other value is ignored, with a warning, so a
 * typo never turns sending on: it only leaves the default as it was.
 *
 * @param raw - `DORKOS_TELEMETRY_DEFAULT` as set.
 * @param warn - Where the warning for an ignored value goes.
 */
export function readOperatorDefaultOff(
  raw: string | undefined,
  warn: (message: string) => void = (message) => logger.warn(`[Telemetry] ${message}`)
): boolean {
  const value = raw?.trim().toLowerCase();
  if (!value) return false;
  if (value === 'off') return true;
  warn('DORKOS_TELEMETRY_DEFAULT accepts only "off". The value set is ignored.');
  return false;
}

let cached: ChannelDefaultFacts | undefined;

/** This server's per-build facts, read once. */
export function channelDefaultFacts(): ChannelDefaultFacts {
  cached ??= {
    installKind: currentDistribution().kind,
    stamps: currentBuildStamps().map((stamp) => stamp.channel),
    serverNeedsChoice: regionNeedsChoice(serverRegionSignals()),
    operatorDefaultOff: readOperatorDefaultOff(env.DORKOS_TELEMETRY_DEFAULT),
  };
  return cached;
}

/**
 * This server's per-build default (`resolveChannelDefault` over
 * {@link channelDefaultFacts}): `off` on a source build, with
 * `DORKOS_TELEMETRY_DEFAULT=off`, or with the switch off. What every sender and display passes to the consent helpers.
 */
export function channelDefaultHere(): ChannelDefault {
  return resolveChannelDefault(channelDefaultFacts());
}

/** What {@link effectiveTelemetryHere} reads besides the stored block; tests replace it. */
export interface TelemetryHere {
  /** This build's per-build default; {@link channelDefaultHere} by default. */
  readonly channelDefault?: ChannelDefault;
  /** The env kill switches; this server's own by default. */
  readonly env?: TelemetryEnv;
}

/** What the informing first-run card must add for this install. */
export interface SharingCardFacts {
  /** An older version ran here and ignored a `false` in the file, so the card says so. */
  readonly repeated: boolean;
  /** The channels the file turns off, which stay off. */
  readonly keptOff: Tier1Channel[];
}

/**
 * The telemetry block as it is in force on this server, for anything that
 * shows it to a person (`GET /api/config`), with this build's
 * `channelDefault` beside it so the first-run card can pick its variant. See
 * `effectiveTier1Telemetry`.
 *
 * Under `DO_NOT_TRACK` or `DORKOS_TELEMETRY_DISABLED` the default reads `off`:
 * nothing is sent, so the card must never say DorkOS shares. The same goes for
 * an install whose file turns all three channels off before the notice was
 * shown (`channelDefaultForInstall`).
 *
 * @param config - The stored telemetry block.
 * @param here - The build's default and the env kill switches.
 */
export function effectiveTelemetryHere<T extends Tier1ConsentConfig>(
  config: T,
  here: TelemetryHere = {}
): ReturnType<typeof effectiveTier1Telemetry<T>> & {
  channelDefault: ChannelDefault;
  sharingCard: SharingCardFacts;
} {
  const killed = isTelemetryDisabledByEnv(
    here.env ?? {
      DO_NOT_TRACK: env.DO_NOT_TRACK,
      DORKOS_TELEMETRY_DISABLED: env.DORKOS_TELEMETRY_DISABLED,
    }
  );
  const channelDefault = killed
    ? 'off'
    : channelDefaultForInstall(config, here.channelDefault ?? channelDefaultHere());
  return {
    ...effectiveTier1Telemetry(config, channelDefault),
    channelDefault,
    sharingCard: {
      repeated: channelValuesAreOldDefaults(config),
      keptOff: channelsStoredOff(config),
    },
  };
}
