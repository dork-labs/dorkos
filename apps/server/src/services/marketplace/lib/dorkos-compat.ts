/**
 * Whether a package can run on this DorkOS, by the `minDorkosVersion` its
 * manifest declares (DOR-4254). An install refuses a package that needs a
 * newer DorkOS, and an update check never offers one.
 *
 * @module services/marketplace/lib/dorkos-compat
 */
import { lt as semverLt, valid as semverValid } from 'semver';
import type { MarketplacePackageManifest } from '@dorkos/marketplace';
import { IS_DEV_BUILD, SERVER_VERSION } from '../../../lib/version.js';
import { InvalidPackageError } from '../installer/errors.js';

/** The validator-style code on a refusal for a DorkOS that is too old. */
export const NEEDS_NEWER_DORKOS = 'NEEDS_NEWER_DORKOS';

/** A package's minimum DorkOS version, and the older one running here. */
export interface NeedsNewerDorkos {
  /** The version the package's `minDorkosVersion` names. */
  required: string;
  /** The version this computer runs. */
  running: string;
}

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
 * The install refusal for a too-old DorkOS, naming both versions.
 *
 * @param needs - The two versions.
 * @returns An {@link InvalidPackageError} with code {@link NEEDS_NEWER_DORKOS}.
 */
export function needsNewerDorkosError(needs: NeedsNewerDorkos): InvalidPackageError {
  return new InvalidPackageError(
    [
      `This package needs DorkOS ${needs.required} or newer, and this computer has ` +
        `${needs.running}. Update DorkOS, then try again.`,
    ],
    [NEEDS_NEWER_DORKOS]
  );
}

/**
 * Refuse a package that needs a newer DorkOS than the one running.
 *
 * @param manifest - The package's manifest.
 * @param running - This computer's DorkOS version; `undefined` skips the check.
 * @throws {InvalidPackageError} With code {@link NEEDS_NEWER_DORKOS}, naming both versions.
 */
export function assertRunsOnThisDorkos(
  manifest: Pick<MarketplacePackageManifest, 'minDorkosVersion'>,
  running: string | undefined
): void {
  const needs = needsNewerDorkos(manifest, running);
  if (needs) throw needsNewerDorkosError(needs);
}
