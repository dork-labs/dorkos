/**
 * Whether the pull requests on a list are open, merged or closed (DOR-5458).
 * Read apart from the list, so a slow GitHub never holds the list up, and
 * silent when it can't be told: a row without a state is the row as it was.
 *
 * @module entities/work-graph/model/use-pull-request-states
 */
import { keepPreviousData, useQueries } from '@tanstack/react-query';
import {
  PULL_REQUEST_STATES_MAX_REFS,
  type PullRequestState,
  type PullRequestStates,
} from '@dorkos/shared/pull-request-states';
import type { PullRequestListSubject } from '@dorkos/shared/transport-work-graph';
import type { WorkItem } from '@dorkos/shared/work-graph-reads';
import { useTransport } from '@/layers/shared/model';
import { pullRequestUrl } from '../lib/work-item-words';
import { workGraphKeys } from './work-graph-keys';

/** How long a state is taken as current: as long as the server keeps one. */
const STATES_STALE_MS = 2 * 60_000;

/** Every state read so far, by pull request. */
function byRef(results: { data: PullRequestStates | undefined }[]): Map<string, PullRequestState> {
  return new Map(
    results.flatMap(({ data }) => (data?.states ?? []).map(({ ref, state }) => [ref, state]))
  );
}

/**
 * The states of these pull requests, by id. One GitHub can't be asked about,
 * or that couldn't be read, is absent.
 *
 * @param items - The pull requests on screen.
 * @param about - The agent or chat the list is about.
 */
export function usePullRequestStates(
  items: readonly WorkItem[],
  about: PullRequestListSubject
): ReadonlyMap<string, PullRequestState> {
  const transport = useTransport();
  const refs = items.map((item) => item.ref.id).filter((id) => pullRequestUrl(id) !== null);
  const pages = Array.from(
    { length: Math.ceil(refs.length / PULL_REQUEST_STATES_MAX_REFS) },
    (_, page) =>
      refs.slice(page * PULL_REQUEST_STATES_MAX_REFS, (page + 1) * PULL_REQUEST_STATES_MAX_REFS)
  );
  return useQueries({
    queries: pages.map((page) => ({
      queryKey: workGraphKeys.pullRequestStates(page, about),
      queryFn: () => transport.getPullRequestStates(page, about),
      staleTime: STATES_STALE_MS,
      retry: false,
      // A new pull request at the top changes the question, not the other answers.
      placeholderData: keepPreviousData,
    })),
    combine: byRef,
  });
}
