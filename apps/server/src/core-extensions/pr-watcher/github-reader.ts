/**
 * The watch's reads, through the person's GitHub connection (`ctx.connections`).
 * PR Watcher never holds a token: DorkOS makes each call with the account the
 * person approved and records it under this mini app's name.
 */
import type { ExtensionConnectionsApi } from '@dorkos/extension-api/server';
import {
  REVIEWS_PER_PAGE,
  WatchReadError,
  type CheckRunSnapshot,
  type CommentSnapshot,
  type GitHubReader,
  type PrRef,
  type ReviewSnapshot,
} from './watch-core.js';

/** The four catalog operations the manifest declares (spec §11.5). */
export const OPS = {
  pullRequest: 'GITHUB_GET_A_PULL_REQUEST',
  checkRuns: 'GITHUB_LIST_CHECK_RUNS_FOR_A_REF',
  reviews: 'GITHUB_LIST_REVIEWS_FOR_A_PULL_REQUEST',
  comments: 'GITHUB_LIST_ISSUE_COMMENTS',
} as const;

type Raw = Record<string, unknown>;

/**
 * The GitHub answer inside a connection's result. The catalog hands back
 * GitHub's own JSON, sometimes wrapped once in `details` or `data`.
 */
function unwrap(data: unknown, listKey?: string): unknown {
  if (Array.isArray(data) || typeof data !== 'object' || data === null) return data;
  const obj = data as Raw;
  if (listKey && Array.isArray(obj[listKey])) return obj;
  if ('id' in obj || 'state' in obj) return obj;
  for (const key of ['details', 'data', 'response_data']) {
    if (key in obj) return unwrap(obj[key], listKey);
  }
  return obj;
}

function login(user: unknown): string {
  const name = (user as Raw | null | undefined)?.login;
  return typeof name === 'string' ? name : 'someone';
}

/**
 * A {@link GitHubReader} over `ctx.connections`.
 *
 * @param connections - This mini app's `ctx.connections`.
 */
export function connectionReader(connections: ExtensionConnectionsApi): GitHubReader {
  async function read(op: string, params: Record<string, unknown>): Promise<unknown> {
    let result;
    try {
      result = await connections.read(op, params);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'EXTENSION_CONNECTION_SPEND_REFUSED') {
        throw new WatchReadError('spend_refused', 'A spending limit refused the read.');
      }
      throw new WatchReadError('failed', (err as Error).message);
    }
    if (result.status !== 'success') {
      const reason = /rate/i.test(result.code) ? 'rate_limited' : 'failed';
      throw new WatchReadError(reason, result.message);
    }
    return result.data;
  }

  const base = (ref: PrRef) => ({ owner: ref.owner, repo: ref.repo });

  return {
    async pullRequest(ref) {
      const pr = unwrap(await read(OPS.pullRequest, { ...base(ref), pull_number: ref.number })) as Raw;
      const head = pr.head as Raw | undefined;
      return {
        state: pr.state === 'closed' ? 'closed' : 'open',
        merged: pr.merged === true || typeof pr.merged_at === 'string',
        mergedBy: pr.merged_by ? login(pr.merged_by) : null,
        headSha: typeof head?.sha === 'string' ? head.sha : '',
      };
    },
    async checkRuns(ref, sha): Promise<CheckRunSnapshot[]> {
      const body = unwrap(
        await read(OPS.checkRuns, { ...base(ref), ref: sha, per_page: 100 }),
        'check_runs'
      ) as Raw;
      const runs = (Array.isArray(body) ? body : body.check_runs) as Raw[] | undefined;
      return (runs ?? []).map((r) => ({
        id: Number(r.id),
        name: String(r.name ?? ''),
        status: String(r.status ?? ''),
        conclusion: typeof r.conclusion === 'string' ? r.conclusion : null,
      }));
    },
    async reviews(ref, page): Promise<ReviewSnapshot[]> {
      const list = unwrap(
        await read(OPS.reviews, { ...base(ref), pull_number: ref.number, per_page: REVIEWS_PER_PAGE, page })
      ) as Raw[];
      return (Array.isArray(list) ? list : []).map((r) => ({
        id: Number(r.id),
        author: login(r.user),
        state: String(r.state ?? ''),
        body: typeof r.body === 'string' ? r.body : '',
      }));
    },
    async comments(ref, since): Promise<CommentSnapshot[]> {
      const list = unwrap(
        await read(OPS.comments, { ...base(ref), issue_number: ref.number, since, per_page: 100 })
      ) as Raw[];
      return (Array.isArray(list) ? list : []).map((c) => ({
        id: Number(c.id),
        author: login(c.user),
        body: typeof c.body === 'string' ? c.body : '',
        createdAt: typeof c.created_at === 'string' ? c.created_at : since,
      }));
    },
  };
}
