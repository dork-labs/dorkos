/**
 * The way out a waiting line offers when a limit a person can raise holds it.
 *
 * @module entities/config/ui/ChangeLimitButton
 */
import { useAppStore, type ControlCenterRow } from '@/layers/shared/model';
import { cn } from '@/layers/shared/lib';

/**
 * Opens the Control Center with one limit's row in view and focused.
 *
 * Small on screen; below `md` an invisible 4px reach makes it easier to tap. No
 * more than that: a queued row puts other buttons 8px away.
 */
export function ChangeLimitButton({
  row,
  className,
}: {
  /** The limit that holds the line. */
  row: ControlCenterRow;
  /** Extra classes for where it sits. */
  className?: string;
}) {
  const openControlCenterAt = useAppStore((s) => s.openControlCenterAt);
  return (
    <button
      type="button"
      onClick={() => openControlCenterAt(row)}
      className={cn(
        'focus-ring text-muted-foreground hover:text-foreground relative shrink-0 rounded underline underline-offset-2 after:absolute after:-inset-1 md:after:hidden',
        className
      )}
    >
      Change limit
    </button>
  );
}
