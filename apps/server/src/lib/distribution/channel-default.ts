/**
 * This server's facts for the per-build telemetry default (ADR 261122-133041),
 * gathered in one place so every sender and every display reads the same ones.
 *
 * The decision itself is not made here: `resolveChannelDefault` and the
 * consent helpers in `@dorkos/shared/telemetry-consent` make it, and the
 * switch `CHANNEL_DEFAULTS_ACTIVE` there keeps it off until Security accepts
 * the ADR. This module only reads:
 *
 * - the install kind, from `lib/distribution` (a server running from source
 *   is `dev`, whatever it inherited);
 * - the official-release stamps beside the bundle, from
 *   `lib/distribution/build-stamp`;
 * - the server's own region signals: its time zone, and its locale from
 *   `LC_ALL`, `LC_MESSAGES` or `LANG`, falling back to the locale the process
 *   runs with. Never an IP lookup.
 *
 * Every input is fixed for the life of the process, so it is read once.
 *
 * @module lib/distribution/channel-default
 */
import {
  effectiveTier1Telemetry,
  regionNeedsChoice,
  type ChannelDefaultFacts,
  type RegionSignals,
  type Tier1ConsentConfig,
} from '@dorkos/shared/telemetry-consent';

import { env } from '../../env.js';
import { currentDistribution } from './index.js';
import { currentBuildStamps } from './build-stamp.js';

/**
 * This server's own locale and time zone.
 *
 * The locale is the first non-empty of `LC_ALL`, `LC_MESSAGES` and `LANG`, the
 * order POSIX reads them in, so `C` and `POSIX` are seen as written. With none
 * set it is unknown, which needs the choice: the locale Node formats with then
 * is ICU's own default (`en-US`), a guess rather than a signal. The desktop
 * app's server inherits the app's environment, which for an app opened from
 * Finder usually has no `LANG`, so it reads unknown too until the shell hands
 * the system locale down.
 *
 * @param locales - The locale variables; this server's own by default.
 * @param timeZone - The time zone; this process's own by default.
 */
export function serverRegionSignals(
  locales: Readonly<Partial<Record<'LC_ALL' | 'LC_MESSAGES' | 'LANG', string>>> = env,
  timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone
): RegionSignals {
  const fromEnv = [locales.LC_ALL, locales.LC_MESSAGES, locales.LANG].find(
    (value) => typeof value === 'string' && value.trim() !== ''
  );
  return { timeZone, locale: fromEnv ?? null };
}

let cached: ChannelDefaultFacts | undefined;

/** This server's per-build facts, read once. */
export function channelDefaultFacts(): ChannelDefaultFacts {
  cached ??= {
    installKind: currentDistribution().kind,
    stamps: currentBuildStamps().map((stamp) => stamp.channel),
    serverNeedsChoice: regionNeedsChoice(serverRegionSignals()),
  };
  return cached;
}

/**
 * The telemetry block as it is in force on this server, for anything that
 * shows it to a person (`GET /api/config`). See `effectiveTier1Telemetry`.
 *
 * @param config - The stored telemetry block.
 */
export function effectiveTelemetryHere<T extends Tier1ConsentConfig>(config: T): T {
  return effectiveTier1Telemetry(config, channelDefaultFacts());
}
