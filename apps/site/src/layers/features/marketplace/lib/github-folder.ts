/**
 * Where a `git-subdir` package lives on GitHub: which repository, which branch
 * or commit, which folder. The README, the updated date and the "Source" link
 * all start from this, so the three can't disagree about the branch.
 *
 * @module features/marketplace/lib/github-folder
 */

import type { GitSubdirSource } from '@dorkos/marketplace';

/** `owner/name` from an https GitHub address. No other host or transport matches. */
const GITHUB_REPO_RE = /^https:\/\/github\.com\/([a-z\d-]+\/[\w.-]+?)(?:\.git)?\/?$/i;

/** A folder in a GitHub repository, at the branch or commit its entry names. */
export interface GithubFolder {
  /** `owner/name`. */
  repo: string;
  /** The entry's commit or branch, else `HEAD`, the repository's default branch. */
  ref: string;
  /** Path from the repository root, with no leading `./` or slash at either end. */
  path: string;
}

/**
 * Read a `git-subdir` source as a GitHub folder.
 *
 * @param source - The `git-subdir` source of a marketplace entry.
 * @returns The folder, or `null` when it isn't on github.com, or when its
 *   repository, branch or path can't be put safely in an address.
 */
export function githubFolderOf(source: GitSubdirSource): GithubFolder | null {
  const repo = GITHUB_REPO_RE.exec(source.url)?.[1];
  if (!repo) return null;
  const ref = source.sha ?? source.ref ?? 'HEAD';
  const refParts = ref.split('/');
  // An empty part would be dropped, and the folder's first part read as the branch.
  if (refParts.includes('')) return null;
  const segments = source.path.split('/').filter((part) => part !== '' && part !== '.');
  if ([...repo.split('/'), ...refParts, ...segments].some(isUnsafePart)) return null;
  return { repo, ref, path: segments.join('/') };
}

/**
 * The raw address of a file in the folder.
 *
 * @param folder - A folder from {@link githubFolderOf}.
 * @param file - The file's name, e.g. `README.md`.
 */
export function rawFileUrl({ repo, ref, path }: GithubFolder, file: string): string {
  return `https://raw.githubusercontent.com/${repo}/${encodePath(ref, path, file)}`;
}

/**
 * The page on github.com that shows the folder.
 *
 * @param folder - A folder from {@link githubFolderOf}.
 */
export function folderPageUrl({ repo, ref, path }: GithubFolder): string {
  return `https://github.com/${repo}/tree/${encodePath(ref, path)}`;
}

/**
 * A URL parser resolves dot parts away, which would land on a different
 * repository or file. Half of a surrogate pair makes `encodeURIComponent` throw.
 */
function isUnsafePart(part: string): boolean {
  return part === '.' || part === '..' || /\p{Surrogate}/u.test(part);
}

/** Join path parts, encoding each segment and keeping the slashes a branch or folder has. */
function encodePath(...parts: string[]): string {
  return parts
    .flatMap((part) => part.split('/'))
    .filter((segment) => segment !== '')
    .map(encodeURIComponent)
    .join('/');
}
