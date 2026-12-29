/**
 * Reads a pull request's state out of GitHub's answer, strictly (DOR-5458): only a number that was
 * asked for, only on the repository that was asked for, and only the three states. Nothing else
 * GitHub says (a title, a name, an error) leaves this file.
 *
 * @module services/connectors/pull-request-states/github-answer
 */
import type { PullRequestState } from '@dorkos/shared/pull-request-states';

type Raw = Record<string, unknown>;

/** Where a connection's answer may wrap GitHub's own JSON. */
const WRAPPERS = ['details', 'data', 'response_data', 'pull_requests', 'items'];

/** How many wrappers deep the answer is looked for. */
const MAX_DEPTH = 4;

function isRecord(value: unknown): value is Raw {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The pull request objects in an answer: a list's items, or the one a single read returns. */
function pullRequestsIn(value: unknown, depth = 0): Raw[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value) || depth > MAX_DEPTH) return [];
  if (typeof value.number === 'number') return [value];
  for (const key of WRAPPERS) {
    const found = pullRequestsIn(value[key], depth + 1);
    if (found.length > 0) return found;
  }
  return [];
}

/** The repository the pull request is on, when the answer names it: a moved one answers under its new name. */
function baseRepo(item: Raw): string | undefined {
  const repo = isRecord(item.base) ? item.base.repo : undefined;
  const name = isRecord(repo) ? repo.full_name : undefined;
  return typeof name === 'string' ? name.toLowerCase() : undefined;
}

function stateOf(item: Raw): PullRequestState | undefined {
  if (typeof item.merged_at === 'string') return 'merged';
  return item.state === 'open' || item.state === 'closed' ? item.state : undefined;
}

/**
 * The states an answer gives, by pull request number.
 *
 * @param data - The read's data, untrusted.
 * @param repo - The repository asked about, `owner/repo` in lower case.
 * @param asked - The numbers asked about; any other is dropped.
 */
export function statesIn(
  data: unknown,
  repo: string,
  asked: ReadonlySet<number>
): Map<number, PullRequestState> {
  const states = new Map<number, PullRequestState>();
  for (const item of pullRequestsIn(data)) {
    if (typeof item.number !== 'number' || !asked.has(item.number)) continue;
    if ((baseRepo(item) ?? repo) !== repo) continue;
    const state = stateOf(item);
    if (state) states.set(item.number, state);
  }
  return states;
}
