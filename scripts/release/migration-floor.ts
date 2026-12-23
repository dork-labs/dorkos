/**
 * The release version must reach the newest config migration key.
 *
 * `conf` runs a `CONFIG_MIGRATIONS` key only when the app's version is at or
 * above it. A PR that adds `'0.143.0'` and a release that ships as `0.142.1`
 * means that migration silently runs for nobody; one release had to jump from
 * 0.66.0 to 0.73.0 to reach its keys. So the planned version is the higher of
 * the fragments' bump and the newest key above the last release.
 *
 * The keys above the last release must form a chain the table's own rule
 * builds. A new key opens the key right above the newest tag: the next patch
 * or the next minor. When that key is taken by a migration that has not
 * shipped yet, the author opens the next minor above it ("0.160.0 is taken,
 * so this opens 0.161.0"), so two or more unreleased migrations stack. The
 * pending keys, sorted, must therefore start at the next patch or the next
 * minor after the last release, and each one after must be exactly the next
 * minor after the one before; the release then reaches the top one. Anything
 * else (a first key further up, a gap in the chain, a major jump) is refused,
 * not followed: it is almost surely a typo, and following it would skip
 * versions. Before this rule, any stack of two keys stopped the daily cut
 * until a person named the version by hand (Dec 23, 0.160.0 and 0.161.0).
 *
 * An explicit `--version` is a person's choice, so it may name any version at
 * or above the newest key, and is refused below it.
 *
 * Reads the release point's table as text (`migration-table.ts`) and
 * runs nothing from it.
 *
 * @module scripts/release/migration-floor
 */
import {
  MIGRATIONS_FILE,
  compareSemver,
  pendingKeys,
  readMigrationTable,
} from './migration-table.ts';
import { ReleaseCommitError } from './errors.ts';
import { parseVersion, type BumpDecision } from './fragments.ts';

/** The keys still to run for someone on `previous`, oldest first; empty when none is. */
export function pendingMigrationKeys(migrationsText: string, previous: string): string[] {
  let entries;
  try {
    entries = readMigrationTable(migrationsText);
  } catch (error) {
    throw new ReleaseCommitError(
      `${MIGRATIONS_FILE} ${error instanceof Error ? error.message : String(error)}; the release cannot tell which migrations it must reach.`
    );
  }
  return pendingKeys(entries, previous).sort(compareSemver);
}

/** The next minor after `version` (`X.Y.Z` → `X.(Y+1).0`). */
function nextMinorAfter(version: string, label: string): string {
  const [major, minor] = parseVersion(version, label);
  return `${major}.${minor + 1}.0`;
}

/**
 * Check that `pending` (sorted, oldest first) climbs from the first key the
 * table's rule opens after `previous`, one next minor at a time; throws the
 * typo refusal naming the first key that breaks it.
 */
function assertKeyChain(previous: string, pending: readonly string[]): void {
  const [major, minor, patch] = parseVersion(previous, '--previous');
  const nextPatch = `${major}.${minor}.${patch + 1}`;
  const nextMinor = `${major}.${minor + 1}.0`;
  const opening = `${MIGRATIONS_FILE} has the key`;
  const typo = 'It is almost surely a typo; fix it in a PR, or name the version with --version.';
  pending.forEach((key, index) => {
    if (index === 0) {
      if (key !== nextPatch && key !== nextMinor)
        throw new ReleaseCommitError(
          `${opening} '${key}', which is neither the next patch (${nextPatch}) nor the next minor (${nextMinor}) after ${previous}. ${typo}`
        );
      return;
    }
    const below = pending[index - 1]!;
    const expected = nextMinorAfter(below, MIGRATIONS_FILE);
    if (key !== expected)
      throw new ReleaseCommitError(
        `${opening} '${key}', which is neither the next patch (${nextPatch}) nor the next minor (${nextMinor}) after ${previous}, nor the next minor (${expected}) after the pending key '${below}' below it, so it breaks the chain of stacked keys. ${typo}`
      );
  });
}

/**
 * Raise `decision` to the newest of the `pending` keys (sorted, oldest
 * first), or refuse. Returns the decision unchanged when no key is pending or
 * the bump already reaches the newest.
 */
export function applyMigrationFloor(
  decision: BumpDecision,
  previous: string,
  pending: readonly string[]
): BumpDecision {
  const newest = pending.at(-1);
  if (newest === undefined) return decision;
  const withKey = { ...decision, migrationKey: newest };
  if (decision.bump === 'override') {
    if (compareSemver(decision.version, newest) >= 0) return withKey;
    throw new ReleaseCommitError(
      `--version ${decision.version} is below the newest config migration key, '${newest}', so that migration would never run.`
    );
  }
  assertKeyChain(previous, pending);
  if (compareSemver(decision.version, newest) >= 0) return withKey;
  // The fragments always reach the next patch, so a raise is to a minor: the
  // next one, or the top of a chain of stacked keys above it.
  const stacked =
    pending.length > 1 ? `, the top of the stacked pending keys ${pending.join(', ')},` : '';
  return {
    ...withKey,
    bump: 'minor',
    reason: `the config migration key '${newest}'${stacked} runs only from ${newest}, above the ${decision.version} the fragments call for (${decision.reason})`,
    version: newest,
    raisedFrom: decision.version,
  };
}
