/**
 * Whether a package can run on this DorkOS, by the `minDorkosVersion` its
 * manifest declares (DOR-4254). An install and its preview refuse a package
 * that needs a newer DorkOS, and an update check never offers one.
 *
 * A dev link (DOR-2696) is not checked: it runs the person's own folder, and
 * skips every content check an install makes, schedules included.
 *
 * @module services/marketplace/lib/dorkos-compat
 */
import { lt as semverLt, valid as semverValid } from 'semver';
import type { MarketplacePackageManifest } from '@dorkos/marketplace';
import { IS_DEV_BUILD, SERVER_VERSION } from '../../../lib/version.js';
import { needsNewerDorkosError, type NeedsNewerDorkos } from '../installer/errors.js';

/**
 * The DorkOS version installs are checked against: this build's version, or
 * `undefined` for a development build, which reports `0.0.0` but runs code
 * newer than any release, so no check could be right for it.
 *
 * @returns The running version, or `undefined` when there is nothing to check.
 */
export function runningDorkosVersion(): string | undefined {
  return IS_DEV_BUILD ? undefined : SERVER_VERSION;
}

/**
 * Whether a package needs a newer DorkOS than the one running. Nothing is
 * refused when either side is missing or not semver: a check that can't be
 * read must not block an install the version field never meant to stop.
 *
 * @param manifest - The package's manifest.
 * @param running - This computer's DorkOS version; `undefined` skips the check.
 * @returns The two versions when the package needs a newer DorkOS, else `undefined`.
 */
export function needsNewerDorkos(
  manifest: Pick<MarketplacePackageManifest, 'minDorkosVersion'>,
  running: string | undefined
): NeedsNewerDorkos | undefined {
  const required = manifest.minDorkosVersion;
  if (!required || !running || !semverValid(required) || !semverValid(running)) return undefined;
  return semverLt(running, required) ? { required, running } : undefined;
}

/**
 * Refuse a package that needs a newer DorkOS than the one running.
 *
 * @param manifest - The package's manifest.
 * @param running - This computer's DorkOS version; `undefined` skips the check.
 * @throws {InvalidPackageError} With code `NEEDS_NEWER_DORKOS`, naming both versions.
 */
export function assertRunsOnThisDorkos(
  manifest: Pick<MarketplacePackageManifest, 'minDorkosVersion'>,
  running: string | undefined
): void {
  const needs = needsNewerDorkos(manifest, running);
  if (needs) throw needsNewerDorkosError(needs);
}
