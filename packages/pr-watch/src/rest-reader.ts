/**
 * Reads GitHub's REST API with a token, for the command-line tool. Inside
 * DorkOS the PR Watcher mini app reads through the person's GitHub connection
 * instead and never holds a token.
 *
 * @module rest-reader
 */
import {
  REVIEWS_PER_PAGE,
  WatchReadError,
  type CheckRunSnapshot,
  type CommentSnapshot,
  type GitHubReader,
  type PrRef,
  type PullRequestSnapshot,
  type ReviewSnapshot,
} from './watch-core.ts';

/** What the reader needs: a token, and optionally another API host and `fetch`. */
export interface RestReaderOptions {
  token: string | null;
  apiUrl?: string;
  fetch?: typeof globalThis.fetch;
}

/** GitHub's shapes, only the fields read here. */
interface RawUser {
  login?: string;
}

/**
 * A {@link GitHubReader} over GitHub's REST API.
 *
 * @param options - The token, and the API host for GitHub Enterprise or a test.
 */
export function createRestReader(options: RestReaderOptions): GitHubReader {
  const api = (options.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
  const doFetch = options.fetch ?? globalThis.fetch;

  async function get(path: string): Promise<unknown> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'pr-watch',
    };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    let res: Response;
    try {
      res = await doFetch(`${api}${path}`, { headers });
    } catch {
      // The error's own words may repeat the request, header and all; they are not passed on.
      throw new WatchReadError('failed', 'GitHub did not answer.');
    }
    if (
      res.status === 429 ||
      (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')
    ) {
      throw new WatchReadError('rate_limited', 'GitHub rate limit reached.');
    }
    if (!res.ok) throw new WatchReadError('failed', `GitHub answered ${res.status} for ${path}.`);
    return res.json();
  }

  const repoPath = (ref: PrRef) =>
    `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;

  return {
    async pullRequest(ref): Promise<PullRequestSnapshot> {
      const pr = (await get(`${repoPath(ref)}/pulls/${ref.number}`)) as {
        state?: string;
        merged?: boolean;
        merged_by?: RawUser | null;
        head?: { sha?: string };
      };
      return {
        state: pr.state === 'closed' ? 'closed' : 'open',
        merged: pr.merged === true,
        mergedBy: pr.merged_by?.login ?? null,
        headSha: pr.head?.sha ?? '',
      };
    },
    async checkRuns(ref, sha): Promise<CheckRunSnapshot[]> {
      const body = (await get(
        `${repoPath(ref)}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100`
      )) as {
        check_runs?: Array<{
          id: number;
          name?: string;
          status?: string;
          conclusion?: string | null;
        }>;
      };
      return (body.check_runs ?? []).map((r) => ({
        id: r.id,
        name: r.name ?? '',
        status: r.status ?? '',
        conclusion: r.conclusion ?? null,
      }));
    },
    async reviews(ref, page): Promise<ReviewSnapshot[]> {
      const body = (await get(
        `${repoPath(ref)}/pulls/${ref.number}/reviews?per_page=${REVIEWS_PER_PAGE}&page=${page}`
      )) as Array<{
        id: number;
        user?: RawUser | null;
        state?: string;
        body?: string | null;
      }>;
      return body.map((r) => ({
        id: r.id,
        author: r.user?.login ?? 'someone',
        state: r.state ?? '',
        body: r.body ?? '',
      }));
    },
    async comments(ref, since): Promise<CommentSnapshot[]> {
      const body = (await get(
        `${repoPath(ref)}/issues/${ref.number}/comments?per_page=100&since=${encodeURIComponent(since)}`
      )) as Array<{ id: number; user?: RawUser | null; body?: string | null; created_at?: string }>;
      return body.map((c) => ({
        id: c.id,
        author: c.user?.login ?? 'someone',
        body: c.body ?? '',
        createdAt: c.created_at ?? since,
      }));
    },
  };
}
