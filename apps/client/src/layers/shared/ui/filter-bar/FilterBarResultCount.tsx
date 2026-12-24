import type { ReactNode } from 'react';
import { cn } from '@/layers/shared/lib/utils';
import { Button } from '@/layers/shared/ui/button';
import { useFilterBar } from './FilterBarContext';

interface FilterBarResultCountProps {
  /** Number of items currently displayed. */
  count: number;
  /** Total number of items before filtering. */
  total: number;
  /** Singular noun for the item type (auto-pluralized). */
  noun: string;
  /** What follows the count on the same line, e.g. a "2 failing" button. */
  children?: ReactNode;
  className?: string;
}

/** Displays result count with optional "Clear all" when filters are active. */
function FilterBarResultCount({
  count,
  total,
  noun,
  children,
  className,
}: FilterBarResultCountProps) {
  const { clearAll } = useFilterBar();
  // "1 of 2 pages": a filtered count is out of the total, so the noun follows the total.
  const plural = (count === total ? count : total) === 1 ? noun : `${noun}s`;

  return (
    <div
      data-slot="filter-bar-result-count"
      className={cn('text-muted-foreground ml-auto flex items-center gap-2 text-xs', className)}
    >
      <span>{count === total ? `${count} ${plural}` : `${count} of ${total} ${plural}`}</span>
      {children}
      {count < total && (
        <Button variant="ghost" size="xs" onClick={clearAll}>
          Clear all
        </Button>
      )}
    </div>
  );
}

export { FilterBarResultCount };
