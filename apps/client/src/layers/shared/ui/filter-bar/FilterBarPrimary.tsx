import { useState } from 'react';
import { ChevronDownIcon } from 'lucide-react';
import { cn } from '@/layers/shared/lib/utils';
import { isEnumFilter, type EnumFilterDefinition } from '@/layers/shared/lib/filter-engine';
import { Popover, PopoverContent, PopoverTrigger } from '@/layers/shared/ui/popover';
import { Checkbox } from '@/layers/shared/ui/checkbox';
import { useFilterBar } from './FilterBarContext';

/**
 * Invisible reach that grows this 28px pill to a 44px touch target below `md`.
 *
 * Vertical reach (`-inset-y-2.25`, 9px each side, from inside the 1px border)
 * lands exactly on 26+18=44px.
 * Horizontal reach (`-inset-x-1`, 4px each side) stays inside half of the
 * toolbar's `gap-2` (8px) so neighbouring pills' reach zones meet without
 * overlapping — the same anisotropic budget `PresenceStrip` uses for its row
 * of chips.
 */
const TOUCH_REACH = 'relative after:absolute after:-inset-x-1 after:-inset-y-2.25 md:after:hidden';

interface FilterBarPrimaryProps {
  /** Key into the filter schema — must reference an enum filter. */
  name: string;
  className?: string;
}

/**
 * Always-visible dropdown for a primary enum filter. A multi-select filter
 * keeps it open for more picks; a single-choice one takes one and closes, and
 * picking the chosen option again clears it.
 */
function FilterBarPrimary({ name, className }: FilterBarPrimaryProps) {
  const { schema, values, set } = useFilterBar();
  const [open, setOpen] = useState(false);

  const def = schema.definitions[name];
  if (!def || !isEnumFilter(def)) return null;

  const enumDef = def as EnumFilterDefinition<unknown>;
  const label = enumDef.label ?? name;
  const raw = (values as Record<string, unknown>)[name];
  const selected = enumDef.multi
    ? ((raw ?? []) as string[])
    : typeof raw === 'string' && raw
      ? [raw]
      : [];

  const triggerLabel =
    selected.length === 0
      ? label
      : selected.length === 1
        ? `${label}: ${enumDef.labels?.[selected[0]] ?? selected[0]}`
        : `${label}: ${selected.length} selected`;

  function toggle(option: string) {
    if (!enumDef.multi) {
      set(name, selected[0] === option ? '' : option);
      setOpen(false);
      return;
    }
    const next = selected.includes(option)
      ? selected.filter((v) => v !== option)
      : [...selected, option];
    set(name, next);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        data-slot="filter-bar-primary"
        className={cn(
          'border-input hover:bg-accent hover:text-accent-foreground inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-xs',
          TOUCH_REACH,
          selected.length > 0 && 'border-primary/50',
          className
        )}
      >
        {triggerLabel}
        <ChevronDownIcon className="size-(--size-icon-sm) opacity-50 md:size-3" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-48 p-1">
        {enumDef.options.map((option) => (
          <label
            key={option}
            className="hover:bg-accent flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-xs"
          >
            <Checkbox checked={selected.includes(option)} onCheckedChange={() => toggle(option)} />
            {enumDef.colors?.[option] && (
              <span
                className={cn('size-2 shrink-0 rounded-full bg-current', enumDef.colors[option])}
              />
            )}
            <span>{enumDef.labels?.[option] ?? option}</span>
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export { FilterBarPrimary };
