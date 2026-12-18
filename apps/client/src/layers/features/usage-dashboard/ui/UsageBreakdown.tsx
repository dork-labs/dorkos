import { useEffect, useRef, useState } from 'react';
import type { TurnUsageGroup } from '@dorkos/shared/turn-port';
import { formatModelLabel } from '@/layers/entities/runtime';
import { useSessionRow } from '@/layers/entities/session';
import { Button, SegmentedControl, SegmentedControlItem } from '@/layers/shared/ui';
import { formatCompact, formatCost, formatDateTime } from '../lib/usage-format';
import type { UsageGrouping } from '../model/use-usage-view';

/** How many rows show before "Show all". */
const TOP_ROWS = 10;

/** One grid for the header and every row, so the columns line up. */
const ROW_GRID =
  'grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-3 sm:grid-cols-[minmax(0,1fr)_4rem_5rem_5rem] lg:grid-cols-[minmax(0,1fr)_5rem_6rem_6rem_8rem]';

/** Props for {@link UsageBreakdown}. */
export interface UsageBreakdownProps {
  /** The grouping on screen. */
  group: UsageGrouping;
  /** Called with the grouping the person picked. */
  onGroupChange: (group: UsageGrouping) => void;
  /** The groups, biggest cost first. */
  groups: TurnUsageGroup[];
  /** More groups exist than the read brought back. */
  capped?: boolean;
  /** The range's total cost, for each row's share. */
  totalCost: number;
  /** A row was picked: an agent or model filters the view, a chat opens. */
  onPick: (group: UsageGrouping, key: string) => void;
}

/** Whether an element has scrolled into view once; true from then on. */
function useSeenOnce<T extends Element>() {
  const ref = useRef<T>(null);
  // With no observer to ask (an old browser, a test), every row counts as seen.
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const element = ref.current;
    if (seen || !element) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

/**
 * A chat's title, read only once its row is on screen so "Show all" never
 * asks for hundreds at once. A chat with no title is told apart by its agent
 * and when it started: "Scout · Dec 14, 3:20 PM".
 */
function ChatName({ row }: { row: TurnUsageGroup }) {
  const [ref, seen] = useSeenOnce<HTMLSpanElement>();
  const { data } = useSessionRow(row.key, { nameOnly: true, enabled: seen });
  const title = data?.title?.trim();
  const fallback = row.startedAt
    ? `${row.agentName ?? 'Agent'} · ${formatDateTime(row.startedAt)}`
    : 'Untitled chat';
  return <span ref={ref}>{title || fallback}</span>;
}

/** What a row is called. */
function RowName({ group, row }: { group: UsageGrouping; row: TurnUsageGroup }) {
  if (group === 'agent') {
    return <>{row.name ?? (row.removed ? 'Removed agent' : 'No agent')}</>;
  }
  if (group === 'model') return <>{formatModelLabel(row.key) ?? 'Unknown model'}</>;
  return row.key ? <ChatName row={row} /> : <>No chat</>;
}

/** A thin bar for a row's share of the range's cost. Decorative: the cost says it. */
function ShareBar({ share }: { share: number }) {
  return (
    <span className="bg-muted block h-1 w-full overflow-hidden rounded-full" aria-hidden="true">
      <span
        className="bg-foreground/40 block h-full rounded-full"
        // The share is data, not a design value, so it is set inline.
        style={{ width: `${Math.round(share * 100)}%` }}
      />
    </span>
  );
}

/**
 * Where the range's usage went, by agent, chat or model: turns, tokens, cost
 * and a share bar, top ten first. A table on wider screens, list rows on a
 * phone. The whole row is the target; its button sits in the name cell.
 */
export function UsageBreakdown({
  group,
  onGroupChange,
  groups,
  capped = false,
  totalCost,
  onPick,
}: UsageBreakdownProps) {
  const [showAll, setShowAll] = useState(false);
  const rows = showAll ? groups : groups.slice(0, TOP_ROWS);

  return (
    <section aria-label="Usage breakdown" className="space-y-3">
      <SegmentedControl
        aria-label="Break usage down"
        className="w-fit max-sm:w-full"
        value={group}
        onValueChange={(next) => {
          setShowAll(false);
          onGroupChange(next as UsageGrouping);
        }}
      >
        <SegmentedControlItem value="agent">By agent</SegmentedControlItem>
        <SegmentedControlItem value="chat">By chat</SegmentedControlItem>
        <SegmentedControlItem value="model">By model</SegmentedControlItem>
      </SegmentedControl>

      <div className="rounded-xl border" role="table" aria-label="Usage by group">
        <div
          role="row"
          className={`${ROW_GRID} text-muted-foreground border-b py-2 text-xs max-sm:hidden`}
        >
          <span role="columnheader">Name</span>
          <span role="columnheader" className="text-right">
            Turns
          </span>
          <span role="columnheader" className="text-right">
            Tokens
          </span>
          <span role="columnheader" className="text-right">
            Cost
          </span>
          <span role="columnheader" className="max-lg:hidden">
            <span className="sr-only">Share of cost</span>
          </span>
        </div>
        {rows.map((row) => {
          const share = totalCost > 0 ? row.costUsd / totalCost : 0;
          const tokens = row.inputTokens + row.outputTokens;
          const key = row.key;
          return (
            <div
              key={key ?? 'none'}
              role="row"
              className={`${ROW_GRID} hover:bg-muted/50 relative min-h-11 items-center border-b py-2 text-sm last:border-b-0`}
            >
              <span role="cell" className="min-w-0 space-y-1">
                {key !== null ? (
                  <button
                    type="button"
                    onClick={() => onPick(group, key)}
                    // Stretched over the whole row, so the row is one 44px target.
                    className="text-foreground focus-ring block max-w-full truncate rounded-sm text-left after:absolute after:inset-0 after:content-['']"
                  >
                    <RowName group={group} row={row} />
                  </button>
                ) : (
                  <span className="text-foreground block truncate">
                    <RowName group={group} row={row} />
                  </span>
                )}
                <span className="text-muted-foreground block text-xs tabular-nums sm:hidden">
                  {formatCompact(tokens)} tokens · {formatCompact(row.turns)} turns
                </span>
                <span className="block lg:hidden">
                  <ShareBar share={share} />
                </span>
              </span>
              <span role="cell" className="text-right tabular-nums max-sm:hidden">
                {formatCompact(row.turns)}
              </span>
              <span role="cell" className="text-right tabular-nums max-sm:hidden">
                {formatCompact(tokens)}
              </span>
              <span
                role="cell"
                className="text-foreground self-start text-right tabular-nums sm:self-center"
              >
                {formatCost(row.costUsd, row)}
              </span>
              <span role="cell" className="max-lg:hidden">
                <ShareBar share={share} />
              </span>
            </div>
          );
        })}
      </div>
      {!showAll && groups.length > TOP_ROWS && (
        <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>
          Show all {groups.length}
        </Button>
      )}
      {capped && (showAll || groups.length <= TOP_ROWS) && (
        <p className="text-muted-foreground text-xs">Showing the top {groups.length}.</p>
      )}
    </section>
  );
}
