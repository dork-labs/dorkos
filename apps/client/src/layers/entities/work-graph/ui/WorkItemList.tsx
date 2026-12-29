/**
 * A list of pull requests: what each is, how the chats came to it, when, and
 * whether it is open, merged or closed once that is known (DOR-5458).
 *
 * @module entities/work-graph/ui/WorkItemList
 */
import { Fragment } from 'react';
import {
  ArrowUpRight,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  type LucideIcon,
} from 'lucide-react';
import type { PullRequestState } from '@dorkos/shared/pull-request-states';
import type { WorkItem } from '@dorkos/shared/work-graph-reads';
import { cn } from '@/layers/shared/lib';
import { Button, Skeleton } from '@/layers/shared/ui';
import { dayWords, fromSpinOffsOnly, itemRelations, pullRequestUrl } from '../lib/work-item-words';
import { usePullRequestStates } from '../model/use-pull-request-states';
import type { PullRequestsQuery } from '../model/use-pull-requests';

/**
 * The `data-slot` on each pull request's row.
 *
 * @internal Exported for testing.
 */
export const WORK_ITEM_ROW_SLOT = 'work-item-row';

/** Props for {@link WorkItemList}. */
export interface WorkItemListProps {
  /** The pull requests, as a work graph hook reads them. */
  query: PullRequestsQuery;
  /** What the list says when there are none. */
  emptyText: string;
  /**
   * The chat the list is about, when it is one: an item only the chats below
   * it are linked to says "In a spin-off".
   */
  chatId?: string;
  /** The agent the list is about, when it is one: its GitHub access is tried first. */
  agentId?: string;
  /** Extra classes on the root. */
  className?: string;
}

/**
 * Pull requests, newest first, each a link to GitHub when its reference names
 * a repository, with "Show more" while another page waits.
 *
 * Each pull request's own state arrives after the list, and only when it can be
 * told: with no GitHub connection every row looks the same as before one.
 *
 * @param props - The query, the empty words, and the chat or agent the list is about.
 */
export function WorkItemList({ query, emptyText, chatId, agentId, className }: WorkItemListProps) {
  const states = usePullRequestStates(query.items, { agentId, chatId });
  if (query.isLoading) {
    return (
      <div className={cn('flex flex-col gap-1.5', className)} aria-label="Loading pull requests">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-3/4" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <p className={cn('text-muted-foreground text-sm', className)}>
        Couldn’t read the pull requests.
      </p>
    );
  }
  if (query.items.length === 0) {
    return <p className={cn('text-muted-foreground text-sm', className)}>{emptyText}</p>;
  }
  return (
    <div className={cn('flex flex-col', className)}>
      <ul className="flex flex-col" aria-label="Pull requests">
        {query.items.map((item) => (
          <WorkItemRow
            key={`${item.ref.kind}:${item.ref.id}`}
            item={item}
            chatId={chatId}
            state={states.get(item.ref.id)}
          />
        ))}
      </ul>
      {query.hasMore && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 self-start"
          disabled={query.isLoadingMore}
          onClick={query.loadMore}
        >
          {query.isLoadingMore ? 'Loading…' : 'Show more'}
        </Button>
      )}
    </div>
  );
}

/**
 * Each state's word, icon and color. The word carries it; the other two only help.
 * Closed is muted, not red: closing a pull request is often just tidying up.
 */
const STATE_LOOKS: Record<PullRequestState, { word: string; icon: LucideIcon; tone: string }> = {
  open: { word: 'Open', icon: GitPullRequest, tone: 'text-status-success-fg' },
  merged: { word: 'Merged', icon: GitMerge, tone: 'text-status-info-fg' },
  closed: { word: 'Closed', icon: GitPullRequestClosed, tone: 'text-muted-foreground' },
};

/** One pull request: its reference, how and when the chats came to it, and its state. */
function WorkItemRow({
  item,
  chatId,
  state,
}: {
  item: WorkItem;
  chatId: string | undefined;
  state: PullRequestState | undefined;
}) {
  const url = pullRequestUrl(item.ref.id);
  const look = state && STATE_LOOKS[state];
  const Icon = look?.icon ?? GitPullRequest;
  const ownerEnd = item.text.indexOf('/') + 1;
  const [owner, rest] = [item.text.slice(0, ownerEnd), item.text.slice(ownerEnd)];
  const detail = [
    ...itemRelations(item.links),
    dayWords(item.firstRecordedOn),
    ...(chatId !== undefined && fromSpinOffsOnly(item, chatId) ? ['In a spin-off'] : []),
  ];
  const body = (
    <>
      <Icon
        aria-hidden
        className={cn('size-(--size-icon-sm) shrink-0', look?.tone ?? 'text-muted-foreground')}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        {/* Wraps rather than truncating: the number at its end tells two rows
            apart. A long one breaks after the owner, not inside a name. */}
        <span className="text-sm wrap-anywhere" data-slot="work-item-text">
          {owner}
          <wbr />
          {rest}
        </span>
        {/* Wraps between its parts rather than truncating: "In a spin-off" at
            its end is the part a narrow panel would cut. */}
        <span className="text-muted-foreground text-xs" data-slot="work-item-detail">
          {detail.map((part, index) => (
            <Fragment key={part}>
              {/* Outside the part, so the line can break here. */}
              {index > 0 && ' '}
              <span className="whitespace-nowrap">
                {part}
                {index < detail.length - 1 && ' ·'}
              </span>
            </Fragment>
          ))}
        </span>
      </span>
      {/* At the row's end, away from how the chats came to it. Its room, as wide as
          "Merged", is kept before the state is known, so no row grows when it arrives. */}
      {url !== null && (
        <span className="min-w-[3.75em] shrink-0 text-right text-xs font-medium">
          {look && (
            <span data-slot="work-item-state" className={look.tone}>
              {look.word}
            </span>
          )}
        </span>
      )}
    </>
  );
  const rowClass = 'flex min-h-11 items-center gap-2 rounded-md px-2 py-1 md:min-h-10';
  return (
    <li data-slot={WORK_ITEM_ROW_SLOT}>
      {url === null ? (
        <div className={rowClass}>{body}</div>
      ) : (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(rowClass, 'focus-ring hover:bg-muted/50 transition-colors')}
        >
          {body}
          <ArrowUpRight
            aria-hidden
            className="text-muted-foreground/70 size-(--size-icon-xs) shrink-0"
          />
          <span className="sr-only">(opens GitHub)</span>
        </a>
      )}
    </li>
  );
}
