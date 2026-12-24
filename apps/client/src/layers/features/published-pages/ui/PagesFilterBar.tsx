import type { UseFilterStateReturn } from '@/layers/shared/model';
import type { FilterDefinition } from '@/layers/shared/lib';
import { FilterBar } from '@/layers/shared/ui/filter-bar';
import { PAGE_DEFAULT_SORT, pageSortOptions } from '../lib/page-filters';
import type { PagesScope } from './PublishedPagesList';

/** Props for {@link PagesFilterBar}. */
interface PagesFilterBarProps {
  state: UseFilterStateReturn<Record<string, FilterDefinition<unknown, unknown>>>;
  /** Pages shown after filtering. */
  count: number;
  /** Pages before filtering. */
  total: number;
  scope: PagesScope;
}

/**
 * The Pages screen's filters (spec §2), on the shared `FilterBar`: search,
 * agent, room, who can open and when it changed, then the count and the sort.
 * A scoped list drops its own filter. On a phone the search takes the full
 * width and the pills scroll sideways in one row, fading at the edge.
 */
export function PagesFilterBar({ state, count, total, scope }: PagesFilterBarProps) {
  return (
    <FilterBar state={state} className="px-0 py-0">
      <FilterBar.Search placeholder="Search pages" className="max-md:basis-full" />
      <div
        role="group"
        aria-label="Filters"
        // The padding keeps focus rings inside the scroller; the fade says "more this way".
        className="-my-1 flex min-w-0 scrollbar-none items-center gap-2 px-0.5 py-1 max-md:flex-1 max-md:overflow-x-auto max-md:[mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] max-md:pr-6"
      >
        {scope.kind !== 'agent' && <FilterBar.Primary name="agent" className="shrink-0" />}
        {scope.kind !== 'room' && <FilterBar.Primary name="room" className="shrink-0" />}
        <FilterBar.Primary name="access" className="shrink-0" />
        <FilterBar.Primary name="updated" className="shrink-0" />
        <FilterBar.Sort
          options={pageSortOptions}
          defaultField={PAGE_DEFAULT_SORT}
          className="shrink-0 md:hidden"
        />
      </div>
      <FilterBar.ResultCount count={count} total={total} noun="page" className="max-md:hidden" />
      <FilterBar.Sort
        options={pageSortOptions}
        defaultField={PAGE_DEFAULT_SORT}
        className="max-md:hidden"
      />
      <FilterBar.ActiveFilters />
    </FilterBar>
  );
}
