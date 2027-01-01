import { useMemo, useState, type ReactNode } from 'react';
import { AnimatePresence } from 'motion/react';
import { FileText, Globe, ListFilter, Users } from 'lucide-react';
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import { appRoutes, applySortAndFilter } from '@/layers/shared/lib';
import { useFilterState, useSafeNavigate } from '@/layers/shared/model';
import { Button, EmptyState, QueryErrorState, Skeleton } from '@/layers/shared/ui';
import { NO_ANSWER, unavailableReason } from '../lib/page-copy';
import {
  PAGE_DEFAULT_SORT,
  groupPages,
  noMatchText,
  pageFilterSchema,
  pageOrigins,
  pageSortOptions,
  type PageGroup,
} from '../lib/page-filters';
import { usePublishedPages, type PagesFilter } from '../model/use-published-pages';
import { PagesFilterBar } from './PagesFilterBar';
import { PagesUnavailable } from './PagesUnavailable';
import { PublishedPageRow } from './PublishedPageRow';
import type { MetaParts } from './PageRowMeta';

/** Which pages a list shows: all of them, one room's, or one agent's. */
export type PagesScope =
  | { kind: 'all' }
  | { kind: 'room'; roomId: string }
  | { kind: 'agent'; agentId: string; name: string };

/** Props for {@link PublishedPagesList}. */
export interface PublishedPagesListProps {
  /** Defaults to every page. */
  scope?: PagesScope;
  /** `full` adds the filter bar, the access column and quick actions. Defaults to `full`. */
  density?: 'full' | 'compact';
}

/**
 * The least time a failed Try again shows its spinner. The server can answer
 * at once without asking DorkOS Cloud, and a press nobody can see looks broken.
 */
const RETRY_VISIBLE_MS = 600;

/** How many rows a compact list shows before "See all". */
const COMPACT_LIMIT = 5;

/**
 * The person's published pages (DOR-5778, the designer's
 * `published-pages-list` spec): every page on the Pages screen with filters in
 * the address, or one room's or one agent's in a compact list with "See all".
 * Says plainly when there are none, when this install can't publish, and when
 * DorkOS Publish didn't answer.
 */
export function PublishedPagesList({
  scope = { kind: 'all' },
  density = 'full',
}: PublishedPagesListProps) {
  const query = usePublishedPages(serverFilter(scope));
  const scoped = query.data ?? [];
  // The refusal being asked about again. A retry puts the query back to loading,
  // so this keeps the message in place instead of swapping it for skeletons.
  const [retried, setRetried] = useState<unknown>(null);

  const retryRefusal = async () => {
    setRetried(query.error);
    const seen = new Promise((resolve) => setTimeout(resolve, RETRY_VISIBLE_MS));
    const result = await query.refetch();
    if (result.isError) await seen;
    setRetried(null);
  };

  if (retried !== null) {
    return <PagesUnavailable error={retried} onRetry={() => void retryRefusal()} isRetrying />;
  }
  if (query.isLoading) return <RowSkeletons />;
  if (query.isError) {
    if (unavailableReason(query.error) !== null) {
      return (
        <PagesUnavailable
          error={query.error}
          onRetry={() => void retryRefusal()}
          isRetrying={false}
        />
      );
    }
    return (
      <QueryErrorState
        title="Couldn’t load published pages"
        description={NO_ANSWER}
        onRetry={() => void query.refetch()}
        isRetrying={query.isFetching}
        className="py-12"
      />
    );
  }
  if (scoped.length === 0) return <ScopeEmpty scope={scope} />;
  return density === 'full' ? (
    <FullList pages={scoped} scope={scope} />
  ) : (
    <CompactList pages={scoped} scope={scope} />
  );
}

/**
 * The server filter a scope asks for. A room's or an agent's pages are always
 * filtered by the server, never picked out of the full list here.
 */
function serverFilter(scope: PagesScope): PagesFilter | undefined {
  if (scope.kind === 'room') return { roomId: scope.roomId };
  if (scope.kind === 'agent') return { agentId: scope.agentId };
  return undefined;
}

/** The meta line a scope shows: no room inside a room, no publisher on a profile. */
function metaFor(scope: PagesScope): MetaParts {
  return scope.kind === 'room' ? 'publisher' : scope.kind === 'agent' ? 'room' : 'publisher-room';
}

/** Three rows in the row's shape while the list loads. No shimmer. */
export function RowSkeletons() {
  return (
    <div className="space-y-1" aria-busy="true" aria-label="Loading published pages">
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-3 py-2.5">
          <Skeleton className="size-8 rounded-md" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-48" />
            <Skeleton className="h-3 w-28" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** What a scope says when it holds no pages. */
function ScopeEmpty({ scope }: { scope: PagesScope }) {
  if (scope.kind === 'room') {
    return (
      <EmptyState
        icon={Users}
        headline="No pages in this room yet"
        description="Pages published here show up here."
        className="py-8"
      />
    );
  }
  if (scope.kind === 'agent') {
    return (
      <EmptyState
        icon={FileText}
        headline={`${scope.name} hasn’t published a page`}
        description="Pages it publishes show up here."
        className="py-8"
      />
    );
  }
  return (
    <EmptyState
      icon={Globe}
      headline="No published pages yet"
      description="Ask an agent to publish a doc or a folder of web files."
      className="py-12"
    />
  );
}

/** Grouped rows, in one roving tab stop. */
function Rows({
  groups,
  density,
  meta,
  listKey,
}: {
  groups: PageGroup[];
  density: 'full' | 'compact';
  meta: MetaParts;
  listKey?: string;
}) {
  // One tab stop: the row last focused keeps it; the row's ↑ and ↓ move it.
  const [active, setActive] = useState<string | null>(null);
  const first = groups[0]?.pages[0]?.pageId;
  const tabStop = groups.some((g) => g.pages.some((p) => p.pageId === active)) ? active : first;
  return (
    <div key={listKey} data-page-list="" className="space-y-4">
      {groups.map((group) => (
        <section key={group.heading ?? 'all'} aria-label={group.heading ?? 'Published pages'}>
          {group.heading && (
            <h3 className="text-muted-foreground px-3 pb-1 text-xs font-medium">{group.heading}</h3>
          )}
          <ul className="space-y-0.5">
            <AnimatePresence initial={false}>
              {group.pages.map((page) => (
                <PublishedPageRow
                  key={page.pageId}
                  page={page}
                  density={density}
                  meta={meta}
                  tabbable={page.pageId === tabStop}
                  onFocusRow={setActive}
                />
              ))}
            </AnimatePresence>
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Every page in scope, with the filter bar synced to the address. */
function FullList({ pages, scope }: { pages: PageRow[]; scope: PagesScope }) {
  const schema = useMemo(() => pageFilterSchema(pages), [pages]);
  const state = useFilterState(schema, { debounce: { search: 200 } });
  const sort = state.sortField || PAGE_DEFAULT_SORT;
  const shown = useMemo(
    () =>
      applySortAndFilter(pages, schema, state.values, pageSortOptions, {
        field: sort,
        direction: state.sortDirection,
      }),
    [pages, schema, state.values, sort, state.sortDirection]
  );
  // A filter change swaps the list at once: a new key, not a reflow.
  const listKey = JSON.stringify([state.values, sort, state.sortDirection]);
  return (
    <div className="space-y-3">
      <PagesFilterBar state={state} count={shown.length} total={pages.length} scope={scope} />
      {shown.length === 0 ? (
        <EmptyState
          icon={ListFilter}
          headline="No pages match"
          description={noMatchText(state.values, pageOrigins(pages).agentLabels)}
          action={{ label: 'Clear filters', onClick: state.clearAll }}
          className="py-12"
        />
      ) : (
        <Rows
          groups={groupPages(shown, sort)}
          density="full"
          meta={metaFor(scope)}
          listKey={listKey}
        />
      )}
    </div>
  );
}

/** A room's or an agent's pages, newest change first, with "See all" past the limit. */
function CompactList({ pages, scope }: { pages: PageRow[]; scope: PagesScope }) {
  const navigate = useSafeNavigate();
  const sorted = useMemo(
    () =>
      applySortAndFilter(pages, pageFilterSchema([]), {}, pageSortOptions, {
        field: PAGE_DEFAULT_SORT,
        direction: 'asc',
      }),
    [pages]
  );
  const search: Record<string, string> =
    scope.kind === 'room'
      ? { room: scope.roomId }
      : scope.kind === 'agent'
        ? { agent: scope.agentId }
        : {};
  let footer: ReactNode = null;
  if (sorted.length > COMPACT_LIMIT) {
    footer = (
      <Button
        variant="link"
        size="sm"
        className="px-3"
        onClick={() => void navigate?.({ ...appRoutes.publishedPages(), search })}
      >
        See all {sorted.length} in Published pages →
      </Button>
    );
  }
  return (
    <div className="space-y-1">
      <Rows
        groups={[{ heading: null, pages: sorted.slice(0, COMPACT_LIMIT) }]}
        density="compact"
        meta={metaFor(scope)}
      />
      {footer}
    </div>
  );
}
