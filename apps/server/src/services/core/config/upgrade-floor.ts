/**
 * What DorkOS settles about a settings file before Conf opens it: refuse an
 * unsupported upgrade before Conf can write defaults, and keep what the file
 * said about the anonymous telemetry channels through a first open.
 */
import semver from 'semver';
import { TIER1_CHANNELS } from '@dorkos/shared/telemetry-consent';
import type { CONFIG_MIGRATIONS } from '../config-migrations/index.js';
import {
  ConfigBootError,
  ConfigRetiredSettingsError,
  ConfigUnreadableError,
  ConfigVersionUnreadableError,
} from './boot-errors.js';
import { readStoredConfigForSalvage } from './salvage-read.js';

/** Oldest release from which a current build can upgrade directly. */
const MINIMUM_CONFIG_UPGRADE_VERSION = '0.115.0';

/**
 * A readable config needs an intermediate release, not corrupt-file recovery.
 *
 * @internal Exported for testing.
 */
export class ConfigUpgradeRequiredError extends ConfigBootError {
  /**
   * Build the two-step upgrade message.
   * @param configPath - The settings file left untouched.
   */
  constructor(configPath: string) {
    const advice = 'Upgrade to 0.115 first, then upgrade to this version.';
    super(
      `DorkOS cannot upgrade these settings directly.\n${advice}\nYour settings have not been changed.`,
      configPath,
      advice,
      undefined
    );
    this.name = 'ConfigUpgradeRequiredError';
  }
}

/** Onboarding step ids only a pre-0.115 release could have stored. */
const RETIRED_ONBOARDING_STEPS = new Set(['tasks', 'adapters']);

/** True when `value` is a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Fields in an unstamped config that only a pre-0.115 release
 * wrote: one the retired v0.44-v0.56 migrators existed to rename or remove.
 * A missing field proves nothing (a person may write one setting by hand), so
 * only a present legacy field counts.
 *
 * @param config - The parsed config object.
 */
function preFloorKeys(config: Record<string, unknown>): string[] {
  const keys: string[] = [];
  if ('sessionSecret' in config) keys.push('sessionSecret');
  const { tunnel, telemetry, onboarding } = config;
  if (isRecord(tunnel)) {
    for (const key of ['passcodeEnabled', 'passcodeHash', 'passcodeSalt']) {
      if (key in tunnel) keys.push(`tunnel.${key}`);
    }
  }
  if (isRecord(telemetry) && 'enabled' in telemetry) keys.push('telemetry.enabled');
  if (isRecord(onboarding)) {
    for (const field of ['completedSteps', 'skippedSteps'] as const) {
      const steps = onboarding[field];
      if (Array.isArray(steps)) {
        for (const step of new Set(steps)) {
          if (typeof step === 'string' && RETIRED_ONBOARDING_STEPS.has(step)) {
            keys.push(`onboarding.${field}: ${JSON.stringify(step)}`);
          }
        }
      }
    }
  }
  return keys;
}

/**
 * Check an existing file before opening Conf, including its defaults merge.
 *
 * Refuses a real pre-0.115 stamp, an unreadable stamp, or an unstamped file
 * carrying retired fields. Any other unstamped file (one written by hand, as
 * the docs suggest, or by the packaged smoke) is current: Conf opens it the way
 * it opens a fresh install and stamps it with this version.
 *
 * The intermediate release itself must still accept earlier configs. Raw dev
 * trees use 0.0.0 rather than a release version and run no release migrations.
 * Neither can establish that a current-release upgrade is taking place.
 * Invalid JSON retains corruption recovery. A present unreadable version must
 * not reach Conf: its recovery would replace the person's settings.
 *
 * @param configPath - Existing config file to inspect, without changing it.
 * @param projectVersion - The version Conf will use for migration selection.
 * @param retryDelaysMs - The normal config-read retry staircase.
 * @returns The parsed file, so nothing has to read it again; `undefined` when
 *   it was not read or is not JSON.
 */
export function assertSupportedConfigUpgrade(
  configPath: string,
  projectVersion: string,
  retryDelaysMs: readonly number[]
): unknown {
  if (!semver.gt(projectVersion, MINIMUM_CONFIG_UPGRADE_VERSION)) return undefined;
  const stored = readStoredConfigForSalvage(configPath, retryDelaysMs);
  if (!stored.read) throw new ConfigUnreadableError(configPath, stored.error);
  const value = stored.value;
  if (!isRecord(value)) return value;
  const internal = (value as { __internal__?: { migrations?: { version?: unknown } } })
    .__internal__;
  const version = internal?.migrations?.version;
  if (version === undefined) {
    const keys = preFloorKeys(value);
    if (keys.length > 0) throw new ConfigRetiredSettingsError(configPath, keys);
    return value;
  }
  if (typeof version !== 'string' || semver.valid(version) === null) {
    throw new ConfigVersionUnreadableError(configPath);
  }
  if (semver.lt(version, MINIMUM_CONFIG_UPGRADE_VERSION)) {
    throw new ConfigUpgradeRequiredError(configPath);
  }
  return value;
}

/**
 * The version of the shipped body that stores `false` for all three channels.
 *
 * Conf runs every migration on a file with no stored version: a brand-new one,
 * and one somebody prepared before the first start. This body then stores
 * `false` for all three channels on any file nobody answered in. That was
 * harmless while such a `false` was ignored. Now it means no
 * (`@dorkos/shared/telemetry-notice`), so a new install would look like a person
 * had turned everything off, and a prepared `usage: false` would turn off the
 * other two. A shipped body can never change, so the values are put back below.
 */
const SEEDING_KEY = '0.57.0';

/** The channel values a file held before its first open; empty for a new file. */
export type FirstOpenChannels = Readonly<Record<string, unknown>>;

/** The store `conf` hands the seeding body. */
type MigrationStore = Parameters<(typeof CONFIG_MIGRATIONS)[typeof SEEDING_KEY]>[0];

/** A table with the seeding body in it. */
type SeedingTable = { readonly [SEEDING_KEY]: (store: MigrationStore) => void };

/** A plain object, or an empty one for anything else. */
const recordOrEmpty = (value: unknown) => (isRecord(value) ? value : {});

/**
 * The channel values a file held before `conf` opened it.
 *
 * @param stored - The parsed file, or `null` when there is none yet.
 * @returns The values, or `null` when a version already ran on this file, or it
 *   could not be read: then the migrations' result stands.
 */
export function firstOpenChannelsOf(stored: unknown): FirstOpenChannels | null {
  if (stored === null) return {};
  if (stored === undefined) return null;
  const file = recordOrEmpty(stored);
  if (recordOrEmpty(recordOrEmpty(file.__internal__).migrations).version !== undefined) return null;
  const telemetry = recordOrEmpty(file.telemetry);
  if (telemetry.userHasDecided === true || telemetry.lastPromptedVersion != null) return null;
  return Object.fromEntries(
    TIER1_CHANNELS.filter((channel) => channel in telemetry).map((c) => [c, telemetry[c]])
  );
}

/**
 * The migration table to open a file with: the same one, except that on a
 * file's first open the channel values are put back right after the body that
 * overwrites them, in the same run.
 *
 * @param migrations - The shipped table, which is never changed.
 * @param channels - What {@link firstOpenChannelsOf} found.
 */
export function keepingFirstOpenChannels<Table extends SeedingTable>(
  migrations: Table,
  channels: FirstOpenChannels | null
): Table {
  if (channels === null) return migrations;
  return {
    ...migrations,
    [SEEDING_KEY]: (store: MigrationStore) => {
      migrations[SEEDING_KEY](store);
      const telemetry = { ...recordOrEmpty(store.get('telemetry')) };
      for (const channel of TIER1_CHANNELS) delete telemetry[channel];
      store.set('telemetry', { ...telemetry, ...channels });
    },
  };
}
