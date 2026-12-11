/**
 * Whether a package's own npm lockfile pins the libraries it declares
 * (DOR-2394).
 *
 * A `package.json` range like `^4.3.6` lets npm pick any matching version on
 * the day of the install, so two people approving the same package can get
 * different code. A lockfile the package ships fixes the exact versions, and
 * the install card says which of the two a person is approving.
 *
 * ## What counts as pinned
 *
 * Only what npm itself obeys, because the install runs npm
 * (`npm-dependencies.ts`, which passes `--package-lock=true` so a person's own
 * npm config cannot switch the lockfile off):
 *
 * - `npm-shrinkwrap.json` when the package ships one, else `package-lock.json`,
 *   the order npm reads them in. `pnpm-lock.yaml` and `yarn.lock` pin nothing
 *   here: npm never reads them.
 * - A library is pinned when the lockfile's `packages["node_modules/<name>"]`
 *   entry has an exact version that satisfies the declared range. npm keeps a
 *   locked version that still fits; one that does not fit, or a missing entry,
 *   is resolved afresh at install time, so that library is not pinned.
 *
 * Every lockfile is in the approval's content hash (`content-hash.ts`), so the
 * lockfile the card describes is the one the install uses: a swapped one is
 * refused.
 *
 * ## When it says nothing
 *
 * "Not pinned" is a claim too, so it is made only when it is known. A lockfile
 * that cannot be read (too large, not JSON, a link), one in the old format
 * without a `packages` map, or a library declared by something other than a
 * version range (a git repo, a tarball, an `npm:` alias) leaves `locked`
 * unset, as does an exact version (`1.3.0`) no lockfile pins, which the card
 * already shows as exact, and the card says nothing about pinning for it. So does a package
 * that steers npm another way: an `overrides` entry in its `package.json`, or
 * a shipped `node_modules`, which npm uses as it is (DOR-2393's
 * `npm-resolution.ts` compares those across an update).
 *
 * @module services/marketplace/lib/npm-lockfile
 */
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { satisfies, valid, validRange } from 'semver';
import { PACKAGE_TEXT_MAX_BYTES, readPackageFileWithin } from '@dorkos/shared/bounded-read';
import { EFFECT_BEARING_PATHS } from '@dorkos/marketplace';
import type { NpmDependency } from './npm-dependencies.js';

/**
 * The npm lockfiles npm obeys, in the order it looks for them: a shrinkwrap
 * wins over a package lock when a package ships both.
 */
export const NPM_LOCKFILES = ['npm-shrinkwrap.json', 'package-lock.json'] as const;

/**
 * The largest lockfile read, in bytes. Lockfiles run far larger than other
 * package text; past this the card makes no claim rather than guess.
 */
export const NPM_LOCKFILE_MAX_BYTES = 5 * 1024 * 1024;

/** What the lockfile says, or why there is nothing to say. */
type LockfileRead =
  { kind: 'none' } | { kind: 'unknown' } | { kind: 'packages'; packages: Record<string, unknown> };

/**
 * Say, for each declared library, whether the package's npm lockfile pins it.
 *
 * Never throws: anything it cannot read leaves the libraries as they were,
 * with no claim either way.
 *
 * @param packageRoot - Absolute path to the package root.
 * @param dependencies - The libraries `readNpmDependencies` returned for it.
 * @returns The same libraries, in order, each with `locked` set to the pinned
 *   version or `null` where that is known, and left unset where it is not.
 */
export async function pinFromLockfile(
  packageRoot: string,
  dependencies: NpmDependency[]
): Promise<NpmDependency[]> {
  if (dependencies.length === 0 || (await steersNpmOtherwise(packageRoot))) return dependencies;
  const lock = await readLockfile(packageRoot);
  if (lock.kind === 'unknown') return dependencies;
  return dependencies.map((dep) => {
    // A git, tarball, `file:` or alias spec is pinned some other way, if at all.
    if (validRange(dep.range) === null) return dep;
    const locked =
      lock.kind === 'none'
        ? null
        : lockedVersion(lock.packages[`node_modules/${dep.name}`], dep.range);
    // An exact version (`1.3.0`) leaves npm no choice for the library itself,
    // so "npm picks the version" would be wrong; the card shows the version.
    if (locked === null && valid(dep.range) !== null) return dep;
    return { ...dep, locked };
  });
}

/** The exact version a lockfile entry pins for `range`, or `null` when npm will choose. */
function lockedVersion(entry: unknown, range: string): string | null {
  if (!entry || typeof entry !== 'object') return null;
  const { version, link } = entry as { version?: unknown; link?: unknown };
  if (link === true || typeof version !== 'string' || valid(version) === null) return null;
  return satisfies(version, range) ? version : null;
}

/**
 * Whether the package ships a `node_modules` (of any kind) or declares
 * `overrides`, or its `package.json` cannot be read. Either can change what
 * npm installs whatever the lockfile says, so the card then makes no claim.
 */
async function steersNpmOtherwise(packageRoot: string): Promise<boolean> {
  try {
    await lstat(path.join(packageRoot, 'node_modules'));
    return true;
  } catch {
    // None shipped: the usual case.
  }
  try {
    const manifest = JSON.parse(
      await readPackageFileWithin(
        packageRoot,
        EFFECT_BEARING_PATHS.npmManifest,
        PACKAGE_TEXT_MAX_BYTES,
        "The package's package.json"
      )
    ) as { overrides?: unknown } | null;
    return manifest?.overrides !== undefined;
  } catch {
    return true;
  }
}

/** Read the lockfile npm would use, the first of {@link NPM_LOCKFILES} that exists. */
async function readLockfile(packageRoot: string): Promise<LockfileRead> {
  for (const file of NPM_LOCKFILES) {
    let text: string;
    try {
      text = await readPackageFileWithin(
        packageRoot,
        file,
        NPM_LOCKFILE_MAX_BYTES,
        `The package's ${file}`
      );
    } catch (err) {
      // Missing: npm looks for the next one. Anything else: npm would use this
      // file, and DorkOS cannot say what it pins.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return { kind: 'unknown' };
    }
    try {
      const parsed = JSON.parse(text) as { packages?: unknown };
      const packages = parsed?.packages;
      if (!packages || typeof packages !== 'object') return { kind: 'unknown' };
      return { kind: 'packages', packages: packages as Record<string, unknown> };
    } catch {
      return { kind: 'unknown' };
    }
  }
  return { kind: 'none' };
}
