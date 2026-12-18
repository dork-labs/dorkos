import { InfoTip, Tooltip, TooltipContent, TooltipTrigger } from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib';
import { formatCompact, formatCost, formatDelta, type UsageDelta } from '../lib/usage-format';
import type { UsageTotals } from '../lib/usage-totals';

/** The words the cost tile and its tip both say. */
const COST_ESTIMATE_NOTE = 'Estimated at API prices';

/** Props for {@link UsageStatTiles}. */
export interface UsageStatTilesProps {
  /** This period. */
  totals: UsageTotals;
  /** The period before, or `null` with nothing to compare. */
  previous: UsageTotals | null;
}

/** One tile: label above value, a hint, and the change from the period before. */
function StatTile({
  label,
  value,
  hint,
  delta,
  tip,
}: {
  label: string;
  value: string;
  hint?: string;
  delta: UsageDelta | null;
  tip?: string;
}) {
  return (
    <div
      data-slot="usage-stat"
      className="min-w-0 space-y-1 p-3 sm:rounded-xl sm:border sm:p-4 lg:space-y-1.5"
    >
      <div className="text-muted-foreground flex items-center gap-1 text-xs">
        <span className="truncate">{label}</span>
        {tip && <InfoTip label={`About ${label.toLowerCase()}`}>{tip}</InfoTip>}
      </div>
      <p className="text-foreground truncate text-lg font-semibold tabular-nums sm:text-2xl">
        {value}
      </p>
      <div className="text-muted-foreground flex flex-wrap items-baseline gap-x-2 text-xs">
        {/* Wraps rather than truncates: the cost tile's hint is the honesty line. */}
        {hint && <span className="max-sm:hidden">{hint}</span>}
        {delta && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                // The label says the same words to a screen reader as the tip.
                className={cn('tabular-nums', delta.direction === 'flat' && 'opacity-70')}
                aria-label={`${delta.text} from the period before`}
              >
                {delta.text}
              </span>
            </TooltipTrigger>
            <TooltipContent>From the period before</TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

/**
 * Cost, tokens and turns for the range, each with its change from the period
 * of the same length before. Three tiles across; one card of three columns
 * on a phone.
 */
export function UsageStatTiles({ totals, previous }: UsageStatTilesProps) {
  return (
    <div className="grid grid-cols-3 rounded-xl border sm:gap-3 sm:rounded-none sm:border-0">
      <StatTile
        label="Cost"
        value={formatCost(totals.costUsd, totals)}
        hint={COST_ESTIMATE_NOTE}
        tip={COST_ESTIMATE_NOTE}
        delta={previous ? formatDelta(totals.costUsd, previous.costUsd) : null}
      />
      <StatTile
        label="Tokens"
        value={formatCompact(totals.tokens)}
        hint={`${formatCompact(totals.inputTokens)} in / ${formatCompact(totals.outputTokens)} out`}
        delta={previous ? formatDelta(totals.tokens, previous.tokens) : null}
      />
      <StatTile
        label="Turns"
        value={formatCompact(totals.turns)}
        delta={previous ? formatDelta(totals.turns, previous.turns) : null}
      />
    </div>
  );
}
