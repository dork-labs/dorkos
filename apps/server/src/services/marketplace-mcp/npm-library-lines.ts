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
 * author's words, so each is capped ({@link capLibraryText}) and written out
 * escaped with every hidden character shown, so it cannot forge the card's
 * sentences.
 *
 * @module services/marketplace-mcp/npm-library-lines
 */
import type { MarketplaceRisk } from '@dorkos/shared/approval-schemas';
import {
  NPM_LIBRARY_NAME_SHOWN_MAX,
  NPM_LIBRARY_RANGE_SHOWN_MAX,
  capLibraryText,
  compareNpmLibraries,
  type PreviewNpmDependency,
} from '@dorkos/shared/marketplace-schemas';
import { whole } from './approval-summary-rows.js';

/** A library's name, capped and escaped. */
export const libraryName = (library: PreviewNpmDependency): string =>
  whole(capLibraryText(library.name, NPM_LIBRARY_NAME_SHOWN_MAX));

/** A version range, capped and escaped. */
export const libraryRange = (range: string): string =>
  whole(capLibraryText(range, NPM_LIBRARY_RANGE_SHOWN_MAX));

/** `"zod" "^4.3.6"`: a library and its range, as every card writes it. */
export const libraryText = (library: PreviewNpmDependency): string =>
  `${libraryName(library)} ${libraryRange(library.range)}`;

/**
 * One line per library an install downloads, for the card's full text.
 *
 * @param libraries - The libraries the package declares.
 */
export function describeInstallLibraries(libraries: readonly PreviewNpmDependency[]): string[] {
  return libraries.map(
    (library) =>
      `  downloads the npm library ${libraryText(library)}${library.optional ? ' (optional)' : ''}`
  );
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
  const { added, changed, unchanged } = compareNpmLibraries(next, installed);
  const same = unchanged.length;
  return [
    ...added.map((library) => `  downloads the new npm library ${libraryText(library)}`),
    ...changed.map(
      ({ library, was }) =>
        `  downloads the npm library ${libraryText(library)} (was ${libraryRange(was)})`
    ),
    ...(same > 0
      ? [
          same === 1
            ? '  1 npm library it already downloads stays the same'
            : `  ${same.toLocaleString('en-US')} npm libraries it already downloads stay the same`,
        ]
      : []),
  ];
}

/** The summary card's row for one library. */
export const libraryRow = (
  library: PreviewNpmDependency,
  change: MarketplaceRisk['change'],
  was?: string
): MarketplaceRisk => ({
  kind: 'dependency',
  change,
  text: `Downloads the npm library ${libraryText(library)}`,
  ...(was !== undefined && { was: libraryRange(was) }),
});

/**
 * The summary card's rows for an update's libraries: New for a library the
 * installed copy does not declare, Broader (with what it was) for a moved
 * range, and a count of the rest.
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
      ...changed.map(({ library, was }) => libraryRow(library, 'broader', was)),
    ],
    unchangedCount: unchanged.length,
  };
}
