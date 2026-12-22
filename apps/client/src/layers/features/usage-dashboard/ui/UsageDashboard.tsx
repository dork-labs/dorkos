import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Gauge } from 'lucide-react';
import { formatModelLabel } from '@/layers/entities/runtime';
import { useStartNewSession } from '@/layers/entities/session';
import { toSession } from '@/layers/shared/lib';
import { Button, EmptyState, Skeleton } from '@/layers/shared/ui';
import { formatDate } from '../lib/usage-format';
import { USAGE_RANGES } from '../lib/usage-range';
import { useUsageData } from '../model/use-usage-data';
import { useUsageView, type UsageGrouping } from '../model/use-usage-view';
import { ClearUsageHistory } from './ClearUsageHistory';
import { UsageBreakdown } from './UsageBreakdown';
import { UsageDailyChart } from './UsageDailyChart';
import { UsageHeader } from './UsageHeader';
import { UsageStatTiles } from './UsageStatTiles';

/** Props for {@link UsageDashboard}. */
export interface UsageDashboardProps {
  /**
   * What a failed read shows, given a retry. The page hands in its own error
   * state so every Activity view fails the same way.
   */
  renderError: (retry: () => void) => ReactNode;
}

/** Skeleton tiles and rows while the first read is in flight. No stagger. */
function UsageSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading usage">
      <div className="grid grid-cols-3 gap-3">
        {[0, 1, 2].map((tile) => (
          <Skeleton key={tile} className="h-20 rounded-xl sm:h-24" />
        ))}
      </div>
      <Skeleton className="h-[172px] rounded-xl sm:h-[244px]" />
      <div className="space-y-2">
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-11 rounded-lg" />
        ))}
      </div>
    </div>
  );
}

/**
 * The Activity page's Usage view (DOR-5016): what agent turns on this
 * computer used over a range, from the local turn usage history. Stat tiles,
 * a daily chart, and a breakdown by agent, chat or model.
 */
export function UsageDashboard({ renderError }: UsageDashboardProps) {
  const view = useUsageView();
  const data = useUsageData(view);
  const navigate = useNavigate();
  const startNewSession = useStartNewSession();
  const range = USAGE_RANGES.find((option) => option.value === view.range)!;

  const pick = (group: UsageGrouping, key: string) => {
    if (group === 'agent') view.update({ agentId: key });
    else if (group === 'model') view.update({ model: key });
    else void navigate(toSession({ session: key }));
  };

  const header = (
    <UsageHeader
      range={view.range}
      onRangeChange={(next) => view.update({ range: next })}
      agentLabel={view.agentId ? (data.agentName ?? 'Agent') : null}
      model={view.model ? (formatModelLabel(view.model) ?? view.model) : null}
      onClearAgent={() => view.update({ agentId: undefined })}
      onClearModel={() => view.update({ model: undefined })}
      options={<ClearUsageHistory />}
    />
  );

  const filtered = view.agentId !== undefined || view.model !== undefined;
  // With no turns ever there is nothing to range over, so the header goes too.
  const neverUsed = !data.isError && !data.isLoading && data.since === null;

  let body: ReactNode;
  if (data.isError) {
    body = renderError(data.refetch);
  } else if (data.isLoading) {
    body = <UsageSkeleton />;
  } else if (neverUsed) {
    body = (
      <EmptyState
        icon={Gauge}
        headline="No agent turns yet."
        description="Usage shows up after an agent finishes its first turn."
        action={{ label: 'Start a chat', onClick: () => startNewSession() }}
        className="py-16"
      />
    );
  } else if (data.totals.turns === 0) {
    body = (
      <div className="flex flex-col items-center gap-2 py-16 text-center">
        <p className="text-foreground text-sm font-medium">Nothing {range.phrase}.</p>
        {view.range !== 'all' && (
          <Button variant="link" size="sm" onClick={() => view.update({ range: 'all' })}>
            Show all time
          </Button>
        )}
        {filtered && (
          <Button
            variant="link"
            size="sm"
            onClick={() => view.update({ agentId: undefined, model: undefined })}
          >
            Remove filters
          </Button>
        )}
      </div>
    );
  } else {
    const unpriced = data.totals.unpricedTurns;
    const since = data.since ?? data.from;
    const startsLater = Date.parse(since) > Date.parse(data.from);
    body = (
      <div className="space-y-4">
        <UsageStatTiles totals={data.totals} previous={data.previous} />
        <UsageDailyChart days={data.days} />
        <UsageBreakdown
          group={view.group}
          onGroupChange={(next) => view.update({ group: next })}
          groups={data.groups}
          capped={data.capped}
          totalCost={data.totals.costUsd}
          onPick={pick}
        />
        {(unpriced > 0 || startsLater) && (
          <div className="text-muted-foreground space-y-1 text-xs">
            {unpriced > 0 && (
              <p>{unpriced === 1 ? '1 turn has no price.' : `${unpriced} turns have no price.`}</p>
            )}
            {startsLater && <p>Counted from {formatDate(since)}.</p>}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!neverUsed && header}
      {/* A new range or grouping crossfades; reduced motion swaps at once. */}
      <div
        key={`${view.range}:${view.group}:${view.agentId ?? ''}:${view.model ?? ''}`}
        className="animate-in fade-in duration-150 motion-reduce:animate-none"
      >
        {body}
      </div>
    </div>
  );
}
