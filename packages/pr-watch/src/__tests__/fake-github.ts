/**
 * A made-up GitHub for tests: one pull request whose state a test changes, a
 * reader over it, and a `fetch` that answers GitHub's REST paths from it.
 */
import type {
  CheckRunSnapshot,
  CommentSnapshot,
  GitHubReader,
  PullRequestSnapshot,
  ReviewSnapshot,
} from '../watch-core.ts';

/** The pull request's state, changed by the test between polls. */
export interface FakePr {
  pr: PullRequestSnapshot;
  checks: Record<string, CheckRunSnapshot[]>;
  reviews: ReviewSnapshot[];
  comments: CommentSnapshot[];
  reads: number;
  /** When set, every read throws this. */
  failWith?: Error;
}

/** A new open pull request on head `aaaaaaa1`. */
export function fakePr(): FakePr {
  return {
    pr: { state: 'open', merged: false, mergedBy: null, headSha: 'aaaaaaa1' },
    checks: {},
    reviews: [],
    comments: [],
    reads: 0,
  };
}

/** A reader over `fake`, counting reads. */
export function fakeReader(fake: FakePr): GitHubReader {
  const read = <T>(value: () => T): Promise<T> => {
    fake.reads += 1;
    if (fake.failWith) return Promise.reject(fake.failWith);
    return Promise.resolve(structuredClone(value()));
  };
  return {
    pullRequest: () => read(() => fake.pr),
    checkRuns: (_ref, sha) => read(() => fake.checks[sha] ?? []),
    reviews: (_ref, page) => read(() => pageOf(fake.reviews, page)),
    comments: (_ref, since) => read(() => fake.comments.filter((c) => c.createdAt >= since)),
  };
}

/** A `fetch` that answers GitHub's REST paths for `acme/site#123` from `fake`, and records POSTs. */
export function fakeFetch(fake: FakePr, posts: Array<{ url: string; body: string }> = []) {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (init?.method === 'POST') {
      posts.push({ url: url.toString(), body: String(init.body) });
      return new Response(null, { status: 204 });
    }
    fake.reads += 1;
    if (fake.failWith) return json({ message: 'boom' }, 500);
    const path = url.pathname;
    if (path === '/repos/acme/site/pulls/123') {
      return json({
        state: fake.pr.state,
        merged: fake.pr.merged,
        merged_by: fake.pr.mergedBy ? { login: fake.pr.mergedBy } : null,
        head: { sha: fake.pr.headSha },
      });
    }
    const checks = /^\/repos\/acme\/site\/commits\/([^/]+)\/check-runs$/.exec(path);
    if (checks) return json({ check_runs: fake.checks[checks[1]] ?? [] });
    if (path === '/repos/acme/site/pulls/123/reviews') {
      return json(
        pageOf(fake.reviews, Number(url.searchParams.get('page') ?? '1')).map((r) => ({
          id: r.id,
          user: { login: r.author },
          state: r.state,
          body: r.body,
        }))
      );
    }
    if (path === '/repos/acme/site/issues/123/comments') {
      const since = url.searchParams.get('since') ?? '';
      return json(
        fake.comments
          .filter((c) => c.createdAt >= since)
          .map((c) => ({
            id: c.id,
            user: { login: c.author },
            body: c.body,
            created_at: c.createdAt,
          }))
      );
    }
    return json({ message: 'Not Found' }, 404);
  }) as typeof globalThis.fetch;
}

/** One page of reviews as GitHub serves them: oldest first, 100 to a page. */
export function pageOf<T extends { id: number }>(items: readonly T[], page: number): T[] {
  const sorted = [...items].sort((a, b) => a.id - b.id);
  return sorted.slice((page - 1) * 100, page * 100);
}
