/**
 * The npm libraries an update's new version downloads, compared with the
 * installed copy's (DOR-2393).
 *
 * A library is code the package may import, so the update confirm names every
 * one, and a library the installed copy does not declare is a reason to show
 * the confirm at all. The installed list is read from the live folder, so it
 * counts only when the install's files still match their record and its
 * `package.json` is not one the person changed: a list nobody can trust must
 * never make a library look old.
 *
 * Names and ranges are the package author's words. They are capped and shown
 * with every hidden character revealed; React renders them as plain text.
 *
 * @module features/marketplace/lib/update-libraries
 */
import {
  NPM_LIBRARY_NAME_SHOWN_MAX,
  NPM_LIBRARY_RANGE_SHOWN_MAX,
  capLibraryText,
  compareNpmLibraries,
  disclosesAnything,
  revealHiddenCharacters,
  type InstallIntegrity,
  type InstallationUpdateCheck,
  type PreviewNpmDependency,
} from '@dorkos/shared/marketplace-schemas';
import type { DisclosureRow, FormattedPermission } from './format-permissions';

/** The installed copy's `package.json`, as the integrity check names it. */
const NPM_MANIFEST = 'package.json';

/**
 * The installed copy's libraries, only when its files are proven to be the
 * ones installed; otherwise `undefined`, which makes every library New.
 *
 * @param check - The update check.
 * @param integrity - The installation's integrity, when verification answered.
 */
export function trustedInstalledLibraries(
  check: InstallationUpdateCheck,
  integrity: InstallIntegrity | undefined
): PreviewNpmDependency[] | undefined {
  if (integrity?.status !== 'clean' || integrity.customized.includes(NPM_MANIFEST)) {
    return undefined;
  }
  return check.installedNpmDependencies;
}

/**
 * Whether the new version downloads a library whose NAME the installed copy
 * does not declare. A moved range alone is shown, but is not this.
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
 * Whether a row's Update must open the confirm before anything is reinstalled:
 * when the new version runs anything on its own (DOR-2306), when its mini apps
 * were not described, when it brings any mini app, or when it downloads a
 * library the installed copy does not have (DOR-2393). Only a new version
 * that does none of these updates straight from its row.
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
    addsNewLibrary(check, integrity)
  );
}

/** `name@range`, capped and with hidden characters shown. */
function libraryLabel(name: string, range: string): string {
  return revealHiddenCharacters(
    `${capLibraryText(name, NPM_LIBRARY_NAME_SHOWN_MAX)}@${capLibraryText(range, NPM_LIBRARY_RANGE_SHOWN_MAX)}`
  );
}

/** One library as a row. */
function libraryItem(library: PreviewNpmDependency, range = library.range): FormattedPermission {
  return {
    icon: 'globe',
    label: libraryLabel(library.name, range),
    mono: true,
    ...(library.optional && { description: 'Optional' }),
  };
}

/**
 * One row per library the new version downloads: New, Changed (with the
 * installed range beside it) and unchanged, in that order.
 *
 * @param check - The update check.
 * @param integrity - The installation's integrity, when verification answered.
 */
export function libraryRowsOf(
  check: InstallationUpdateCheck,
  integrity: InstallIntegrity | undefined
): DisclosureRow[] {
  const { added, changed, unchanged } = compareNpmLibraries(
    check.npmDependencies ?? [],
    trustedInstalledLibraries(check, integrity)
  );
  return [
    ...added.map((library) => ({ row: libraryItem(library), change: 'new' as const })),
    ...changed.map(({ library, was }) => ({
      row: libraryItem(library),
      change: 'changed' as const,
      previous: libraryItem(library, was),
    })),
    ...unchanged.map((library) => ({ row: libraryItem(library), change: 'unchanged' as const })),
  ];
}
