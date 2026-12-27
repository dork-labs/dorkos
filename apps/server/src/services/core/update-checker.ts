/**
 * Server-side check for a newer DorkOS, with in-memory cache.
 *
 * **It asks where this install gets its updates.** The Mac and Windows apps
 * read the same release file their own updater reads, so an npm version whose
 * app is not built yet is never offered there. Everything else reads npm:
 * Homebrew and Docker are built from the npm release.
 *
 * Key differences from CLI update check:
 * - In-memory cache only (no file I/O — server is long-running)
 * - 1-hour TTL (server stays running, should reflect updates sooner)
 * - 5-second timeout (server has more tolerance than CLI startup)
 *
 * **Nobody waits on npm** (DOR-3226). `GET /api/config` and `check_update`
 * both read this, and opening the app used to wait up to five seconds on the
 * registry: on the first load after start, after each hour, and on EVERY load
 * while the network was slow or down, because a failed check was not recorded.
 * Now a read answers from the cache at once and refreshes it in the
 * background (stale-while-revalidate), one refresh at a time, and a failed
 * refresh waits {@link FAILURE_BACKOFF} before the next try.
 *
 * @module services/update-checker
 */

import { isEnvFlagOn, isTelemetryDisabledByEnv } from '@dorkos/shared/telemetry-consent';
import { repoUrl } from '@dorkos/shared/links';
import { env } from '../../env.js';
import { currentDistribution, type DistributionKind } from '../../lib/distribution/index.js';
import { IS_DEV_BUILD } from '../../lib/version.js';
import { isPersonalComputer } from './server-role/role-checks.js';

const CACHE_TTL = 60 * 60 * 1000; // 1 hour
/** How long a failed or timed-out check waits before the next one. */
const FAILURE_BACKOFF = 5 * 60 * 1000; // 5 minutes
const FETCH_TIMEOUT = 5000; // 5 seconds
/**
 * A version the registry may answer: `MAJOR.MINOR.PATCH`, with an optional
 * pre-release and build, and nothing else. The answer is shown to a person and
 * compared against the running version, so anything else is not believed.
 */
const VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
/** The longest version string believed. */
const MAX_VERSION_LENGTH = 64;

const NPM_LATEST_URL = 'https://registry.npmjs.org/dorkos/latest';

/** The release file each desktop app's own updater reads, on the newest release. */
const APP_RELEASE_FILES: Partial<Record<DistributionKind, string>> = {
  'desktop-mac': repoUrl('/releases/latest/download/latest-mac.yml'),
  'desktop-windows': repoUrl('/releases/latest/download/latest.yml'),
};

let cachedLatest: string | null = null;
/** When the next refresh is due, epoch ms. `0` means now. */
let nextCheckAt = 0;
/** The refresh in flight, so a second read never starts another. */
let refreshing: Promise<void> | null = null;

/**
 * Whether this server may look for a newer version at all.
 *
 * A dev build never phones home. A hub never updates itself: DorkOS Cloud
 * upgrades hubs in waves, so an "update available" there would ask a person
 * to do something they cannot. `DORKOS_UPDATE_CHECK_DISABLED` is how a test
 * server (the contract harness) stays off the network, and `DO_NOT_TRACK` or
 * `DORKOS_TELEMETRY_DISABLED` turn it off too, since they mean nothing is sent.
 * The background marketplace update check follows the same switch (DOR-3069).
 */
export function checksRegistry(): boolean {
  if (IS_DEV_BUILD) return false;
  // A hub never updates itself: DorkOS Cloud upgrades hubs in waves. Nor does
  // an agent computer, whose image its hub chooses (DOR-2940). Only a person's
  // own computer asks the registry.
  if (!isPersonalComputer()) return false;
  if (isTelemetryDisabledByEnv(env)) return false;
  return !isEnvFlagOn(env.DORKOS_UPDATE_CHECK_DISABLED);
}

/**
 * Read the newest version published for this kind of install.
 *
 * @param signal - Aborts the request.
 */
async function fetchPublishedVersion(signal: AbortSignal): Promise<unknown> {
  const appReleaseFile = APP_RELEASE_FILES[currentDistribution().kind];
  const res = await fetch(appReleaseFile ?? NPM_LATEST_URL, { signal });
  if (!res.ok) throw new Error(`the update source answered ${res.status}`);
  if (appReleaseFile === undefined) return ((await res.json()) as { version?: unknown }).version;
  // One top-level line of the file, so no YAML parser is needed.
  return /^version:[ \t]*['"]?([^\s'"]+)/m.exec(await res.text())?.[1];
}

/** Ask once, and record the answer or the failure. */
async function refresh(): Promise<void> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  try {
    const version = await fetchPublishedVersion(controller.signal);
    // An answer that is not a version is a failed check, with the same back-off.
    if (
      typeof version !== 'string' ||
      version.length > MAX_VERSION_LENGTH ||
      !VERSION_PATTERN.test(version)
    )
      throw new Error('the update source answered no version');
    cachedLatest = version;
    nextCheckAt = Date.now() + CACHE_TTL;
  } catch {
    // Keep the last answer, and do not ask again on every read while the
    // network is down.
    nextCheckAt = Date.now() + FAILURE_BACKOFF;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Get the latest version of DorkOS published for this kind of install.
 *
 * Answers from the in-memory cache at once, and starts a background refresh
 * when the cache is due. So the first read after start answers `null`, and the
 * reads after the refresh lands answer the version.
 *
 * @returns The latest version string, or null if unknown
 */
export async function getLatestVersion(): Promise<string | null> {
  if (!checksRegistry()) return null;
  if (refreshing === null && Date.now() >= nextCheckAt) {
    refreshing = refresh().finally(() => {
      refreshing = null;
    });
  }
  return cachedLatest;
}

/**
 * Wait for the refresh in flight, if any. Useful for testing.
 *
 * @internal Exported for testing only.
 */
export async function settleRefresh(): Promise<void> {
  await refreshing;
}

/**
 * Reset the in-memory cache. Useful for testing.
 *
 * @internal Exported for testing only.
 */
export function resetCache(): void {
  cachedLatest = null;
  nextCheckAt = 0;
  refreshing = null;
}
