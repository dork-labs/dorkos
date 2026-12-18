import { useState } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib';
import { formatCompact, formatCost, formatDayKey } from '../lib/usage-format';
import type { UsageDay } from '../lib/usage-range';

type ChartMeasure = 'cost' | 'tokens';

/** Props for {@link UsageDailyChart}. */
export interface UsageDailyChartProps {
  /** One bar per day, oldest first. */
  days: UsageDay[];
}

/** One day's value, as the caption writes it. */
function dayText(day: UsageDay, measure: ChartMeasure): string {
  return measure === 'cost' ? formatCost(day.costUsd, day) : `${formatCompact(day.tokens)} tokens`;
}

/**
 * Cost (or tokens) per day as plain bars. Bars are neutral ink; only today's
 * bar, or the one under the pointer, is orange. No stacking, no grow-in.
 */
export function UsageDailyChart({ days }: UsageDailyChartProps) {
  const [measure, setMeasure] = useState<ChartMeasure>('cost');
  const [hovered, setHovered] = useState<number | null>(null);
  const valueOf = (day: UsageDay) => (measure === 'cost' ? day.costUsd : day.tokens);
  const max = Math.max(...days.map(valueOf), 0) || 1;
  const focus = hovered ?? days.findIndex((day) => day.isToday);
  const focused = days[focus] ?? days[days.length - 1];
  const label = `${measure === 'cost' ? 'Cost' : 'Tokens'} per day, ${days.length} days`;
  const middle = days[Math.floor(days.length / 2)];

  return (
    <section aria-label="Daily usage" className="space-y-3 rounded-xl border p-3 sm:p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-muted-foreground min-w-0 truncate text-xs tabular-nums">
          {focused
            ? `${formatDayKey(focused.key)} · ${dayText(focused, measure)} · ${formatCompact(focused.turns)} turns`
            : null}
        </p>
        <SegmentedControl
          aria-label="Chart shows"
          className="w-fit shrink-0"
          value={measure}
          onValueChange={(next) => setMeasure(next as ChartMeasure)}
        >
          <SegmentedControlItem value="cost">Cost</SegmentedControlItem>
          <SegmentedControlItem value="tokens">Tokens</SegmentedControlItem>
        </SegmentedControl>
      </div>
      <div
        role="img"
        aria-label={label}
        className="flex h-[140px] items-end gap-px sm:h-[200px] sm:gap-0.5"
        onMouseLeave={() => setHovered(null)}
      >
        {days.map((day, index) => (
          // Hover only lights a bar and names its day in the caption above; the
          // chart reads as one image, so a bar is no stop for a keyboard or a thumb.
          <div
            key={day.key}
            role="presentation"
            data-slot="usage-bar"
            data-today={day.isToday || undefined}
            className="flex h-full min-w-0 flex-1 items-end"
            onMouseEnter={() => setHovered(index)}
          >
            <div
              className={cn(
                'w-full rounded-t-sm',
                index === focus ? 'bg-brand' : 'bg-foreground/15'
              )}
              // The height is data, not a design value, so it is set inline.
              style={{
                height: `${Math.max((valueOf(day) / max) * 100, valueOf(day) > 0 ? 2 : 0)}%`,
              }}
            />
          </div>
        ))}
      </div>
      <div className="text-muted-foreground text-2xs flex justify-between tabular-nums" aria-hidden>
        <span>{days[0] ? formatDayKey(days[0].key) : null}</span>
        {days.length > 2 && middle && <span>{formatDayKey(middle.key)}</span>}
        {days.length > 1 && <span>{formatDayKey(days[days.length - 1]!.key)}</span>}
      </div>
    </section>
  );
}
