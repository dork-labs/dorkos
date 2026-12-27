import * as React from 'react';
import type { PermissionState } from '@dorkos/shared/permissions';

import { cn } from '@/layers/shared/lib/utils';
import { SegmentedControl, SegmentedControlItem } from './segmented-control';
import { TOUCH_TARGET_MIN_H } from './touch-target';

/**
 * The three states in the order a person reads them: strictest first. The labels
 * are what picking one does; a sentence says "Blocked" and "Allowed".
 */
const STATES: readonly { value: PermissionState; label: string }[] = [
  { value: 'blocked', label: 'Block' },
  { value: 'ask', label: 'Ask' },
  { value: 'allowed', label: 'Allow' },
];

/** Props for {@link PermissionStateSwitch}. */
export interface PermissionStateSwitchProps {
  /** The state shown as selected; `undefined` shows none (still loading). */
  value: PermissionState | undefined;
  /** Called with the state a person picked. */
  onChange: (next: PermissionState) => void;
  /**
   * A floor area is never Allowed, so only Block and Ask are offered (spec
   * `agent-permissions` D3).
   */
  floor?: boolean;
  /** Ask never stops this one (a read), so only Block and Allow are offered. */
  neverAsks?: boolean;
  /** Disable the whole control, e.g. while a write is in flight. */
  disabled?: boolean;
  /**
   * A save is running: picks are ignored and the control dims, but it stays on, so the
   * keyboard keeps its place.
   */
  busy?: boolean;
  /** What the control is about, for assistive technology. */
  'aria-label': string;
  /** Extra classes for the row. */
  className?: string;
}

/**
 * The three-way permission switch: Block · Ask · Allow.
 *
 * A radiogroup built on {@link SegmentedControl}, so arrow keys move between the
 * states and there is one Tab stop for the row. Put it inside a
 * `@container`: it is full width with 44px segments until that container has room
 * for it beside its label. No state is drawn in red: red is reserved for alarms, and
 * Blocked is a setting a person chose, not something wrong (ADR `260822-235801`).
 *
 * @param props - See {@link PermissionStateSwitchProps}.
 */
export function PermissionStateSwitch({
  value,
  onChange,
  floor = false,
  neverAsks = false,
  disabled = false,
  busy = false,
  className,
  'aria-label': ariaLabel,
}: PermissionStateSwitchProps) {
  const states = STATES.filter(
    (s) => !(floor && s.value === 'allowed') && !(neverAsks && s.value === 'ask')
  );
  return (
    <SegmentedControl
      aria-label={ariaLabel}
      value={value ?? ''}
      aria-busy={busy}
      onValueChange={(next) => {
        if (!busy) onChange(next as PermissionState);
      }}
      disabled={disabled}
      className={cn('w-full @sm:w-auto', className)}
    >
      {states.map((state) => (
        <SegmentedControlItem
          key={state.value}
          value={state.value}
          className={cn(TOUCH_TARGET_MIN_H, '@sm:min-w-13 md:@sm:min-h-0 @lg:min-w-16')}
        >
          {state.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}
