import { ChevronDown } from 'lucide-react';

import { cn } from '@/layers/shared/lib';
import { TOUCH_HIT_AREA } from '@/layers/shared/ui';

interface TelemetryPayloadToggleProps {
  /** Whether the payload region this toggle controls is expanded. */
  open: boolean;
  /** Flip the expanded state. */
  onToggle: () => void;
  /**
   * What the payload is, when a page has more than one toggle: the button's
   * accessible name becomes "See what’s sent: <subject>", so each one is told
   * apart while still starting with the words on screen.
   */
  subject?: string;
  /** The id of the payload region it opens; set while that region is on the page. */
  controls?: string;
  /** Optional classes for the button. */
  className?: string;
}

/**
 * The "See what's sent" progressive-disclosure toggle — a text link with a
 * chevron that flips when the payload is open. Presentational and controlled;
 * the caller owns the open state and the region being revealed. Shared so the
 * consent card and each Privacy & Data sample ({@link TelemetryChannelSample}) offer the
 * exact same affordance.
 *
 * @param open - Whether the controlled payload region is expanded.
 * @param onToggle - Flip the expanded state.
 * @param subject - What the payload is, when the page has several toggles.
 * @param controls - The id of the payload region it opens, while it is shown.
 * @param className - Optional classes for the button.
 */
export function TelemetryPayloadToggle({
  open,
  onToggle,
  subject,
  controls,
  className,
}: TelemetryPayloadToggleProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={controls}
      aria-label={subject ? `See what’s sent: ${subject}` : undefined}
      className={cn(
        TOUCH_HIT_AREA,
        'text-foreground focus-visible:ring-ring inline-flex min-h-6 items-center gap-1 rounded-sm text-xs font-medium underline underline-offset-2 outline-none hover:no-underline focus-visible:ring-2',
        className
      )}
    >
      See what’s sent
      <ChevronDown
        aria-hidden
        className={cn(
          'size-(--size-icon-sm) transition-transform duration-200 md:size-3',
          open && 'rotate-180'
        )}
      />
    </button>
  );
}
