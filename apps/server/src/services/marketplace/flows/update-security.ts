/**
 * Which releases an update crosses that its marketplace marks as security
 * fixes (DOR-3069). Pure, so the update check and its tests share one rule.
 *
 * @module services/marketplace/flows/update-security
 */
import { gt as semverGt, lte as semverLte, compare as semverCompare, valid } from 'semver';
import type { SecurityRelease } from '@dorkos/marketplace';
import type { UpdateCheckResult } from './update-types.js';

/**
 * The marked releases an offered update reaches, oldest first, or an empty
 * list. Only an `update-available` check can carry one.
 *
 * When both sides are semver, a release counts when it is newer than the
 * installed version and no newer than the offered one, so someone on 1.3.0
 * offered 1.5.0 still hears that 1.4.2 fixed a security problem. When either
 * side is not semver (a commit, a free-form version), only a release whose
 * version is exactly the offered one counts.
 *
 * @param check - The update check for one installation.
 * @param releases - The marketplace's security releases for that package.
 */
export function securityFixesFor(
  check: Pick<UpdateCheckResult, 'status' | 'installedVersion' | 'latestVersion'>,
  releases: readonly SecurityRelease[] | undefined
): SecurityRelease[] {
  if (check.status !== 'update-available' || !releases?.length) return [];
  const { installedVersion: installed, latestVersion: latest } = check;
  const reached =
    valid(installed) && valid(latest)
      ? releases.filter((r) => semverGt(r.version, installed) && semverLte(r.version, latest))
      : releases.filter((r) => r.version === latest);
  return dedupeByVersion(reached).sort((a, b) => semverCompare(a.version, b.version));
}

/** One entry per version; the first listed wins, so a later duplicate can't rewrite it. */
function dedupeByVersion(releases: SecurityRelease[]): SecurityRelease[] {
  const seen = new Set<string>();
  return releases.filter((r) => !seen.has(r.version) && seen.add(r.version));
}
