/**
 * The npm libraries an update's new version downloads, compared with the
 * installed copy's (DOR-2393).
 *
 * A library is code the package may import, so the update confirm names every
 * one, and a library the installed copy does not have is a reason to show the
 * confirm at all. The server offers the installed list only when the install's
 * integrity vouches for its `package.json`; the app checks the same rule again
 * against the integrity it reads itself ({@link vouchesForFile}), so a list
 * nobody can trust never makes a library look old.
 *
 * A move to or from a spec that is not a version range (git, GitHub, a tarball
 * URL, `file:`, `link:`, an `npm:` alias) is a different library, so it is New
 * and forces the confirm; only a moved version range is Changed and does not.
 *
 * Names and ranges are the package author's words: capped here, and drawn by
 * the dialog as plain text with each hidden character shown as a chip.
 *
 * @module features/marketplace/lib/update-libraries
 */
import {
  NPM_LIBRARY_NAME_SHOWN_MAX,
  NPM_LIBRARY_RANGE_SHOWN_MAX,
  capLibraryText,
  compareNpmLibraries,
  disclosesAnything,
  vouchesForFile,
  type InstallIntegrity,
  type InstallationUpdateCheck,
  type PreviewNpmDependency,
} from '@dorkos/shared/marketplace-schemas';

/** The installed copy's npm manifest, as the integrity check names it. */
const NPM_MANIFEST = 'package.json';

/**
 * The installed copy's libraries, only when its `package.json` is proven to
 * be the one installed; otherwise `undefined`, which makes every library New.
 *
 * @param check - The update check.
 * @param integrity - The installation's integrity, when verification answered.
 */
export function trustedInstalledLibraries(
  check: InstallationUpdateCheck,
  integrity: InstallIntegrity | undefined
): PreviewNpmDependency[] | undefined {
  return vouchesForFile(integrity, NPM_MANIFEST) ? check.installedNpmDependencies : undefined;
}

/**
 * Whether the new version downloads a library the installed copy does not
 * have: a new name, or a spec that moved to or from a non-range spec. A moved
 * version range alone is shown, but is not this.
 *
 * @param check - The update check.
 * @param integrity - The installation's integrity, when verification answered.
 */
export function addsNewLibrary(
  check: InstallationUpdateCheck,
  integrity: InstallIntegrity | undefined
): boolean {
  return (
    compareNpmLibraries(check.npmDependencies ?? [], trustedInstalledLibraries(check, integrity))
      .added.length > 0
  );
}

/**
 * Whether the new version changes which exact library versions npm fetches
 * for the same names and ranges (a lockfile, shrinkwrap, `overrides` or a
 * shipped `node_modules`). A server too old to say counts as yes when the new
 * version has libraries at all.
 *
 * @param check - The update check.
 */
export function changesNpmResolution(check: InstallationUpdateCheck): boolean {
  if (check.npmResolutionChanged !== undefined) return check.npmResolutionChanged;
  return (check.npmDependencies?.length ?? 0) > 0;
}

/**
 * Whether a row's Update must open the confirm before anything is reinstalled:
 * when the new version runs anything on its own (DOR-2306), when its mini apps
 * or libraries were not described (an older server), when it brings any mini
 * app, when it downloads a library the installed copy does not have, or when
 * it changes which exact library versions npm fetches (DOR-2393). Only a new
 * version that does none of these updates straight from its row.
 *
 * @param check - The row's update check.
 * @param integrity - The installation's integrity, when verification answered.
 */
export function rowUpdateNeedsConfirm(
  check: InstallationUpdateCheck,
  integrity: InstallIntegrity | undefined
): boolean {
  return (
    disclosesAnything(check.disclosed) ||
    check.extensions === undefined ||
    check.extensions.length > 0 ||
    check.npmDependencies === undefined ||
    addsNewLibrary(check, integrity) ||
    changesNpmResolution(check)
  );
}

/** One library on the confirm, its text capped, compared with the installed copy. */
export interface LibraryLine {
  /** The name, capped; still the author's words, drawn as plain text. */
  name: string;
  /** The spec, capped. */
  range: string;
  /** Whether npm may fail to install it without failing the update. */
  optional: boolean;
  /** New, Changed (a moved version range or a required/optional flip) or unchanged. */
  change: 'new' | 'changed' | 'unchanged';
  /** For a Changed line: the installed spec, capped, and whether it was optional. */
  was?: { range: string; optional: boolean };
}

/** A library's line fields, capped. */
const capped = (library: PreviewNpmDependency) => ({
  name: capLibraryText(library.name, NPM_LIBRARY_NAME_SHOWN_MAX),
  range: capLibraryText(library.range, NPM_LIBRARY_RANGE_SHOWN_MAX),
  optional: Boolean(library.optional),
});

/**
 * One line per library the new version downloads: New, then Changed, then
 * unchanged.
 *
 * @param check - The update check.
 * @param integrity - The installation's integrity, when verification answered.
 */
export function libraryLinesOf(
  check: InstallationUpdateCheck,
  integrity: InstallIntegrity | undefined
): LibraryLine[] {
  const { added, changed, unchanged } = compareNpmLibraries(
    check.npmDependencies ?? [],
    trustedInstalledLibraries(check, integrity)
  );
  return [
    ...added.map((library) => ({ ...capped(library), change: 'new' as const })),
    ...changed.map(({ library, was, wasOptional }) => ({
      ...capped(library),
      change: 'changed' as const,
      was: { range: capLibraryText(was, NPM_LIBRARY_RANGE_SHOWN_MAX), optional: wasOptional },
    })),
    ...unchanged.map((library) => ({ ...capped(library), change: 'unchanged' as const })),
  ];
}
