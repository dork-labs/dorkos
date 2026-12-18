/**
 * The reads behind the Usage view: this period's and the previous period's
 * totals, the daily series and the breakdown, all from the local turn usage
 * history (`GET /api/runs/turn-usage`). Nothing leaves the computer.
 *
 * @module features/usage-dashboard/model/use-usage-data
 */
import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { TurnUsageGroup, TurnUsageReadQuery } from '@dorkos/shared/turn-port';
import { useTransport } from '@/layers/shared/model';
import { dailySeries, rangeWindows, utcOffsetMinutes, type UsageDay } from '../lib/usage-range';
import { sumGroups, type UsageTotals } from '../lib/usage-totals';
import type { UsageViewState } from './use-usage-view';

/** Query key root for every usage history read. */
export const TURN_USAGE_QUERY_KEY = ['turn-usage'] as const;

/** The most breakdown rows one read brings back. */
const BREAKDOWN_LIMIT = 500;

/** Everything the Usage view draws. */
export interface UsageData {
  /** The first read is still in flight. */
  isLoading: boolean;
  /** A read failed. */
  isError: boolean;
  /** Read everything again. */
  refetch: () => void;
  /** This period's totals. */
  totals: UsageTotals;
  /** The previous period's totals, or `null` for all time or before they arrive. */
  previous: UsageTotals | null;
  /** One bar per local day. */
  days: UsageDay[];
  /** The breakdown, biggest cost first. */
  groups: TurnUsageGroup[];
  /** The breakdown stopped at its limit: more groups exist than it shows. */
  capped: boolean;
  /** When the oldest kept turn was kept, or `null` when none is kept. */
  since: string | null;
  /** Where this range starts, ISO 8601. */
  from: string;
  /** The filtered agent's name, when the history knows it. */
  agentName: string | null;
}

/**
 * Read the usage history for the Usage view's state.
 *
 * @param state - The range, grouping and filters.
 */
export function useUsageData(state: UsageViewState): UsageData {
  const transport = useTransport();
  // Every window ends at tomorrow's start, so it holds all day; at midnight the
  // clock moves on and the windows with it.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const timer = setTimeout(() => setNow(new Date()), midnight.getTime() - Date.now() + 1_000);
    return () => clearTimeout(timer);
  }, [now]);
  const windows = useMemo(() => rangeWindows(state.range, now), [state.range, now]);
  const filters = {
    ...(state.agentId ? { agentId: state.agentId } : {}),
    ...(state.model ? { model: state.model } : {}),
  };

  const read = (query: TurnUsageReadQuery | null) => ({
    queryKey: [...TURN_USAGE_QUERY_KEY, query],
    queryFn: () => transport.getTurnUsage(query!),
    enabled: query !== null,
    staleTime: 30_000,
    // Only a read that will run keeps the last answer on screen: a switched-off
    // read (no previous period for All) must not show an old key's data.
    placeholderData: query !== null ? keepPreviousData : undefined,
  });

  const totalsQuery = useQuery(
    read({ groupBy: 'runtime', from: windows.from, to: windows.to, ...filters })
  );
  const previousQuery = useQuery(
    read(windows.previous ? { groupBy: 'runtime', ...windows.previous, ...filters } : null)
  );
  const dailyQuery = useQuery(
    read({
      groupBy: 'day',
      from: windows.from,
      to: windows.to,
      ...filters,
      utcOffsetMinutes: utcOffsetMinutes(now),
      limit: BREAKDOWN_LIMIT,
    })
  );
  const breakdownQuery = useQuery(
    read({
      groupBy: state.group,
      from: windows.from,
      to: windows.to,
      ...filters,
      limit: BREAKDOWN_LIMIT,
    })
  );
  const agentQuery = useQuery(
    read(
      state.agentId
        ? {
            groupBy: 'agent',
            from: rangeWindows('all', now).from,
            to: windows.to,
            agentId: state.agentId,
            limit: 1,
          }
        : null
    )
  );

  const since = totalsQuery.data?.since ?? null;
  const days = useMemo(() => {
    // All time starts at the oldest kept turn, not at the window's far-back start.
    const start = state.range === 'all' ? (since ?? windows.to) : windows.from;
    return dailySeries(dailyQuery.data?.groups ?? [], start, now);
  }, [dailyQuery.data, state.range, since, windows, now]);

  const queries = [totalsQuery, previousQuery, dailyQuery, breakdownQuery];
  return {
    isLoading: totalsQuery.isLoading || dailyQuery.isLoading || breakdownQuery.isLoading,
    isError: queries.some((query) => query.isError),
    refetch: () => {
      for (const query of queries) void query.refetch();
    },
    totals: sumGroups(totalsQuery.data?.groups ?? []),
    previous: windows.previous && previousQuery.data ? sumGroups(previousQuery.data.groups) : null,
    days,
    groups: breakdownQuery.data?.groups ?? [],
    capped: (breakdownQuery.data?.nextCursor ?? null) !== null,
    since,
    from: windows.from,
    // Only the filtered agent's own name, never the last agent's while the new one loads.
    agentName:
      agentQuery.data?.groups[0]?.key === state.agentId
        ? (agentQuery.data?.groups[0]?.name ?? null)
        : null,
  };
}
