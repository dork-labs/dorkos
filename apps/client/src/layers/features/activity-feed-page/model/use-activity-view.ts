/**
 * Which view the Activity page shows: the Activity feed, every recorded
 * action, or what agent turns used. Kept in the URL (`?view=all`,
 * `?view=usage`) so the view survives a reload and a link to it opens the
 * same one.
 *
 * @module features/activity-feed-page/model/use-activity-view
 */
import { useCallback } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';

/** The three views the Activity page can show. */
export type ActivityView = 'activity' | 'all' | 'usage';

/** Return type of {@link useActivityView}. */
export interface UseActivityViewReturn {
  /** The view on screen. `activity` unless the URL says `?view=all` or `?view=usage`. */
  view: ActivityView;
  /** Switch lists. The default view clears the param rather than spelling it. */
  setView: (view: ActivityView) => void;
}

/**
 * URL-synced view state for the Activity page.
 *
 * Reads with `strict: false`, like {@link useActivityFilters}, so any component
 * under `/activity` can ask without naming the route.
 */
export function useActivityView(): UseActivityViewReturn {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as Record<string, string | undefined>;
  const view: ActivityView =
    search.view === 'all' || search.view === 'usage' ? search.view : 'activity';

  const setView = useCallback(
    (next: ActivityView) => {
      navigate({
        search: ((prev: Record<string, string | undefined>) => ({
          ...prev,
          view: next === 'activity' ? undefined : next,
        })) as never,
      });
    },
    [navigate]
  );

  return { view, setView };
}
