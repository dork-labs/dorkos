import type { ReactNode } from 'react';
import {
  RemovableChip,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/layers/shared/ui';
import { USAGE_RANGES, type UsageRange } from '../lib/usage-range';

/** Props for {@link UsageHeader}. */
export interface UsageHeaderProps {
  /** The range on screen. */
  range: UsageRange;
  /** Called with the range the person picked. */
  onRangeChange: (range: UsageRange) => void;
  /** The agent filter's label, or `null` with no agent filter. */
  agentLabel: string | null;
  /** The model filter, or `null` with none. */
  model: string | null;
  /** Drop the agent filter. */
  onClearAgent: () => void;
  /** Drop the model filter. */
  onClearModel: () => void;
  /** What sits at the row's right end: the Usage options menu. */
  options?: ReactNode;
}

/**
 * The Usage view's header: the range (a segmented control, a select on a
 * phone), the one line saying where the numbers live, and any active filter
 * as a removable chip. The options menu ends the row.
 */
export function UsageHeader({
  range,
  onRangeChange,
  agentLabel,
  model,
  onClearAgent,
  onClearModel,
  options,
}: UsageHeaderProps) {
  const pick = (next: string) => onRangeChange(next as UsageRange);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          aria-label="Range"
          className="w-fit shrink-0 max-sm:hidden"
          value={range}
          onValueChange={pick}
        >
          {USAGE_RANGES.map((option) => (
            <SegmentedControlItem key={option.value} value={option.value}>
              {option.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <Select value={range} onValueChange={pick}>
          <SelectTrigger aria-label="Range" className="h-11 min-w-0 flex-1 sm:hidden">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {USAGE_RANGES.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {(agentLabel !== null || model !== null) && (
          <div className="flex flex-wrap items-center gap-2" data-chip-group="">
            {agentLabel !== null && (
              <RemovableChip onRemove={onClearAgent} removeLabel="Remove agent filter">
                {agentLabel}
              </RemovableChip>
            )}
            {model !== null && (
              <RemovableChip onRemove={onClearModel} removeLabel="Remove model filter">
                {model}
              </RemovableChip>
            )}
          </div>
        )}
        {options}
      </div>
      <p className="text-muted-foreground text-xs">Counted on this computer. None of it leaves.</p>
    </div>
  );
}
