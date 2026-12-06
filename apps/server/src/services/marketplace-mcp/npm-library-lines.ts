/**
 * How Marketplace cards name the npm libraries a package downloads (DOR-2393).
 *
 * A library is code the package may import, so a person approving an install
 * or an update is told which ones it fetches, and an update says which are new
 * against the installed copy. The approval is not bound to this list: the
 * content hash already binds the package's `package.json`, so a library added
 * after the yes is refused. This is what the person SEES.
 *
 * Every name and range comes from the package's own `package.json`, the
 * author's words, so each is capped and written out quoted and escaped with
 * every hidden character shown (`describeNpmLibrary` in
 * `@dorkos/shared/marketplace-schemas`, which `dorkos update` prints too), so
 * it cannot forge the card's sentences.
 *
 * @module services/marketplace-mcp/npm-library-lines
 */
import type { MarketplaceRisk } from '@dorkos/shared/approval-schemas';
import {
  compareNpmLibraries,
  describeNpmLibrary,
  describeNpmLibraryWas,
  describeUpdateLibraryLines,
  type PreviewNpmDependency,
} from '@dorkos/shared/marketplace-schemas';

export { describeUnchangedLibraries as unchangedLibrariesLine } from '@dorkos/shared/marketplace-schemas';

/**
 * One line per library an install downloads, for the card's full text.
 *
 * @param libraries - The libraries the package declares.
 */
export function describeInstallLibraries(libraries: readonly PreviewNpmDependency[]): string[] {
  return libraries.map((library) => `  downloads the npm library ${describeNpmLibrary(library)}`);
}

/**
 * One line per library an update's new version adds or changes, and one line
 * counting the ones that stay the same, for the card's full text.
 *
 * @param next - The libraries the new version downloads.
 * @param installed - The installed copy's, only when it was vouched for.
 */
export function describeUpdateLibraries(
  next: readonly PreviewNpmDependency[],
  installed: readonly PreviewNpmDependency[] | undefined
): string[] {
  return describeUpdateLibraryLines(next, installed).map((line) => `  ${line}`);
}

/** The summary card's row for one library. */
export const libraryRow = (
  library: PreviewNpmDependency,
  change: MarketplaceRisk['change'],
  was?: { range: string; optional: boolean }
): MarketplaceRisk => ({
  kind: 'dependency',
  change,
  text: `Downloads the npm library ${describeNpmLibrary(library)}`,
  ...(was !== undefined && { was: describeNpmLibraryWas(library, was.range, was.optional) }),
});

/**
 * The summary card's rows for an update's libraries: New for a library the
 * installed copy does not declare (or whose spec moved off a version range),
 * Broader (with what it was) for a moved range or an optional flip, and a
 * count of the rest.
 *
 * @param next - The libraries the new version downloads.
 * @param installed - The installed copy's, only when it was vouched for.
 */
export function updateLibraryRows(
  next: readonly PreviewNpmDependency[],
  installed: readonly PreviewNpmDependency[] | undefined
): { rows: MarketplaceRisk[]; unchangedCount: number } {
  const { added, changed, unchanged } = compareNpmLibraries(next, installed);
  return {
    rows: [
      ...added.map((library) => libraryRow(library, 'new')),
      ...changed.map(({ library, was, wasOptional }) =>
        libraryRow(library, 'broader', { range: was, optional: wasOptional })
      ),
    ],
    unchangedCount: unchanged.length,
  };
}
