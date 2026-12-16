/**
 * The one way the release tools reach GitHub: a {@link GhCaller} over `fetch`
 * that can touch only the Git Data API of one repository.
 *
 * Every call's URL is parsed first and the parsed URL is what is checked, so a
 * `%2e%2e` segment or a backslash, which `fetch` would normalise out of the
 * prefix, is refused rather than followed. A raw path holding `%` is refused
 * before parsing, and the only query allowed is `?recursive=1`. Only `GET` and `POST` go out, no
 * redirect is followed, every call has a deadline, and the token travels only
 * in the `Authorization` header: no message this module writes names it.
 *
 * @module scripts/release/gh-fetch
 */
import { ReleaseCommitError } from './errors.ts';
import type { GhCaller } from './git-data.ts';

/** The only host the release tools call. */
const GITHUB_API_HOST = 'api.github.com';

/** How long one call may take before it is abandoned. */
const GH_CALL_TIMEOUT_MS = 30_000;

/** What {@link ghFetchCaller} needs. */
export interface GhFetchOptions {
  /** The App token. Never logged. */
  token: string;
  /** `owner/name`; calls outside `/repos/<repo>/git/` are refused. */
  repo: string;
  /** Injected in tests; the global `fetch` otherwise. */
  fetchImpl?: typeof fetch;
}

/** The one query a release call sends: a whole tree in one read. */
const ALLOWED_QUERIES = new Set(['', '?recursive=1']);

/**
 * Parse `path` against the API host and refuse anything but
 * `https://api.github.com/repos/<repo>/git/...`, judged on the parsed URL. No
 * path the release tools build holds `%` or a query other than `?recursive=1`,
 * so either is refused.
 * @internal Exported for testing.
 */
export function gitDataUrl(path: string, repo: string): URL {
  if (path.includes('%'))
    throw new ReleaseCommitError(
      `Refused a call outside /repos/${repo}/git/: ${JSON.stringify(path)} holds %`
    );
  let url: URL;
  try {
    url = new URL(path, `https://${GITHUB_API_HOST}`);
  } catch {
    throw new ReleaseCommitError(`Not a GitHub API path: ${JSON.stringify(path)}`);
  }
  const prefix = `/repos/${repo}/git/`;
  if (
    url.protocol !== 'https:' ||
    url.host !== GITHUB_API_HOST ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== '' ||
    !ALLOWED_QUERIES.has(url.search) ||
    !url.pathname.startsWith(prefix)
  )
    throw new ReleaseCommitError(
      `Refused a call outside ${prefix}: ${JSON.stringify(path)} resolves to ${url.host}${url.pathname}`
    );
  return url;
}

/** A {@link GhCaller} for `repo`'s Git Data API, authenticated with `token`. */
export function ghFetchCaller({ token, repo, fetchImpl = fetch }: GhFetchOptions): GhCaller {
  if (!token) throw new ReleaseCommitError('GH_TOKEN is empty.');
  return async (method, path, body) => {
    if (method !== 'GET' && method !== 'POST')
      throw new ReleaseCommitError(`Refused method ${String(method)}.`);
    const url = gitDataUrl(path, repo);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(GH_CALL_TIMEOUT_MS),
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'dorkos-release',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (error) {
      // The cause's text could carry the request; name only what failed.
      const why = error instanceof Error ? error.name : 'error';
      throw new ReleaseCommitError(`${method} ${url.pathname} did not complete (${why}).`);
    }
    if (!response.ok)
      throw new ReleaseCommitError(
        `GitHub answered ${response.status} to ${method} ${url.pathname}.`
      );
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new ReleaseCommitError(`GitHub's answer to ${method} ${url.pathname} is not JSON.`);
    }
  };
}
