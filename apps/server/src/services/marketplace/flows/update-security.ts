/**
 * Which releases an update crosses that its marketplace marks as security
 * fixes (DOR-3069). Pure, so the update check and its tests share one rule.
 *
 * @module services/marketplace/flows/update-security
 */
import { gt as semverGt, lte as semverLte, compare as semverCompare, valid } from 'semver';
import { SECURITY_SUMMARY_MAX, type SecurityRelease } from '@dorkos/marketplace';
import { stripHiddenCharacters } from '@dorkos/shared/untrusted-text';
import type { UpdateCheckResult } from './update-types.js';

/**
 * The marked releases an offered update reaches, oldest first, or an empty
 * list. Only an `update-available` check can carry one.
 *
 * When both sides are semver, a release counts when it is newer than the
 * installed version and no newer than the offered one, so someone on 1.3.0
 * offered 1.5.0 still hears that 1.4.2 fixed a security problem. When either
 * side is not semver (a commit, a free-form version), only a release whose
 * version is exactly the offered one counts. Each summary is made plain text
 * ({@link plainSummary}).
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
  // A version semver can't order is never compared: one bad mark must not
  // fail the check that offers the update (the schema refuses them too).
  const orderable = releases.filter((r) => valid(r.version) !== null);
  const reached =
    valid(installed) && valid(latest)
      ? orderable.filter((r) => semverGt(r.version, installed) && semverLte(r.version, latest))
      : orderable.filter((r) => r.version === latest);
  return dedupeByVersion(reached)
    .sort((a, b) => semverCompare(a.version, b.version))
    .map(({ version, summary }) => {
      const plain = summary === undefined ? '' : plainSummary(summary);
      return plain ? { version, summary: plain } : { version };
    });
}

/**
 * A marketplace's summary as one line of plain text: every hidden character
 * removed (bidi controls, zero-width and tag characters can reorder or hide
 * what a person reads), control characters and runs of whitespace folded to
 * one space, and the schema's cap kept. Still the
 * marketplace's words, so whoever shows it labels it as theirs.
 *
 * @internal Exported for testing.
 */
export function plainSummary(summary: string): string {
  // Line separators become line breaks, which the fold below turns to spaces.
  const plain = stripHiddenCharacters(summary)
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // By code point, so the cap never splits a character in two.
  return [...plain].slice(0, SECURITY_SUMMARY_MAX).join('');
}

/** One entry per version; the first listed wins, so a later duplicate can't rewrite it. */
function dedupeByVersion(releases: SecurityRelease[]): SecurityRelease[] {
  const seen = new Set<string>();
  return releases.filter((r) => !seen.has(r.version) && seen.add(r.version));
}
