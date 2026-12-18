/**
 * The Usage view's state, kept in the URL so a reload or a link lands on the
 * same range, breakdown and filters: `?view=usage&range=30d&group=model&agent=<id>`.
 *
 * @module features/usage-dashboard/model/use-usage-view
 */
import { useCallback } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { UsageRange } from '../lib/usage-range';

/** How the breakdown groups turns. */
export type UsageGrouping = 'agent' | 'chat' | 'model';

/** What the Usage view shows. */
export interface UsageViewState {
  /** The range; `7d` unless the URL says otherwise. */
  range: UsageRange;
  /** The breakdown's grouping; `agent` unless the URL says otherwise. */
  group: UsageGrouping;
  /** Only this agent's turns, by id. */
  agentId: string | undefined;
  /** Only this model's turns. */
  model: string | undefined;
}

/** Return type of {@link useUsageView}. */
export interface UseUsageViewReturn extends UsageViewState {
  /** Change some of the state; `undefined` clears a filter. Defaults leave the URL. */
  update: (next: Partial<UsageViewState>) => void;
}

/** The URL's params for a state; defaults are left out. */
function toSearch(state: UsageViewState): Record<string, string | undefined> {
  return {
    range: state.range === '7d' ? undefined : state.range,
    group: state.group === 'agent' ? undefined : state.group,
    agent: state.agentId,
    model: state.model,
  };
}

/**
 * URL-synced state for the Usage view. Reads with `strict: false`, like the
 * Activity page's other views.
 */
export function useUsageView(): UseUsageViewReturn {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as Record<string, string | undefined>;
  const state: UsageViewState = {
    range:
      search.range === 'today' || search.range === '30d' || search.range === 'all'
        ? search.range
        : '7d',
    group: search.group === 'chat' || search.group === 'model' ? search.group : 'agent',
    agentId: search.agent || undefined,
    model: search.model || undefined,
  };

  const update = useCallback(
    (next: Partial<UsageViewState>) => {
      navigate({
        search: ((prev: Record<string, string | undefined>) => {
          const merged: UsageViewState = {
            range:
              prev.range === 'today' || prev.range === '30d' || prev.range === 'all'
                ? prev.range
                : '7d',
            group: prev.group === 'chat' || prev.group === 'model' ? prev.group : 'agent',
            agentId: prev.agent || undefined,
            model: prev.model || undefined,
            ...next,
          };
          return { ...prev, ...toSearch(merged) };
        }) as never,
      });
    },
    [navigate]
  );

  return { ...state, update };
}
