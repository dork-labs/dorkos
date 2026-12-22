/**
 * The Inbox's marker in the header — the pill, and nothing else.
 *
 * Split out from the bell so its states are a thing that can be drawn without a
 * server: the wired component subscribes to `/api/events` and three live
 * queries, which is exactly why the playground could never show it before.
 *
 * @module widgets/inbox-bell/ui/InboxBellPill
 */
import type { ComponentProps } from 'react';
import { motion } from 'motion/react';
import { Bell, TriangleAlert } from 'lucide-react';
import { cn, SPRING } from '@/layers/shared/lib';
import { CORNER_COUNT_CAP, CountPill, formatPillCount } from '@/layers/shared/ui';

/**
 * Which silhouette the pill wears.
 *
 * A person reads this pill by shape far more often than by its accessible name,
 * so the two states that mean genuinely different things get genuinely
 * different marks: something is blocked, and something happened.
 *
 * A record rather than a function, because the pill looks the icon up during
 * render (`react-hooks/static-components`).
 */
const PILL_ICONS = {
  waiting: TriangleAlert,
  unread: Bell,
} as const;

/** Which silhouette the pill wears. */
export type InboxBellGlyph = keyof typeof PILL_ICONS;

export interface InboxBellPillProps extends ComponentProps<typeof motion.button> {
  /**
   * Amber or neutral.
   *
   * **Amber means exactly one thing and keeps meaning it:** something is stopped
   * and waiting on a person. Unread activity, live standing permissions and a
   * failed permission read are all neutral, because spending the alarm on news
   * that is not urgent is how a marker stops being read.
   */
  tone: 'waiting' | 'neutral';
  /** The mark. */
  glyph: InboxBellGlyph;
  /** The number, capped. Omit where a count would be a sentence about nothing. */
  count?: number;
  /** The accessible name — the count and what clicking does, spelled out. */
  label: string;
  /** The word beside the number, hidden below `lg` where only the mark and its badge fit. */
  text: string;
}

/**
 * The header pill, as a picture of state.
 *
 * Hover and press are carried by CSS, not only by the motion scale: the shell's
 * `MotionConfig reducedMotion="user"` drops transform animations, and somebody
 * who asked for less motion still has to be able to see that this is a button.
 * The load-bearing part is the BORDER going 60% to full alpha — the `hover:bg-*`
 * utilities replace `bg-status-warning-bg` rather than layering over it, so they
 * only shift the fill a few values per channel. Keep the border change if you
 * tune this; the fill alone is not an affordance.
 *
 * No `AnimatePresence`: the bell unmounts the pill when everything drains, so
 * there is no exit to play, only the entrance beat saying something arrived.
 *
 * @param props - The {@link InboxBellPillProps.tone}, mark, count and words,
 * plus whatever the popover trigger cloned onto it.
 */
export function InboxBellPill({
  tone,
  glyph,
  count,
  label,
  text,
  className,
  ...rest
}: InboxBellPillProps) {
  const Glyph = PILL_ICONS[glyph];

  return (
    <motion.button
      type="button"
      data-testid="inbox-bell"
      data-inbox-trigger=""
      data-tone={tone}
      aria-label={label}
      initial={{ opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      whileHover={{ scale: 1.03 }}
      whileTap={{ scale: 0.98 }}
      transition={SPRING.snap}
      className={cn(
        // **A 44px square below `md`, whatever the number.** On a phone the
        // pill is the same touch target as the header's other controls,
        // and the number rides its corner as a badge. A pill that grew with its
        // count ("9+ unread") spent 23 to 70px of a row that has none to give:
        // with one unread row the bar beside it painted past its own box on
        // Home, Tasks and Team (DOR-2524). From `lg` up the number and its word
        // sit inline again, where the row has room for them.
        'focus-visible:ring-ring relative flex size-11 shrink-0 items-center justify-center rounded-md border text-xs font-medium transition-colors outline-none focus-visible:ring-2 md:h-6 md:w-7 lg:w-auto lg:justify-start lg:gap-1 lg:px-1.5',
        tone === 'waiting'
          ? 'bg-status-warning-bg text-status-warning-fg border-status-warning-border/60 hover:border-status-warning-border hover:bg-status-warning-border/25 active:bg-status-warning-border/40'
          : 'text-muted-foreground border-border/60 hover:border-border hover:bg-muted active:bg-muted/70',
        className
      )}
      {...rest}
    >
      <Glyph aria-hidden className="size-(--size-icon-sm) shrink-0" />
      {count !== undefined && (
        <>
          {/* Below `lg`, the corner count: out of flow, so the number never
            widens the control, and solid in the pill's own ink. Capped at 9+:
            the size of a long queue is on the cards, not on a header chip.
            On a phone it sits INSIDE the 44px square, not over its corner:
            the square fills the 44px row, so the shared corner offset put
            the top of the number above the bar, where the viewport's edge
            cut it off (QA, 0.129.0). From `md` the control is 24px tall in a
            36px row and the corner offset has room to stand proud. */}
          <CountPill
            data-slot="inbox-bell-count"
            count={count}
            placement="corner"
            tone={tone === 'waiting' ? 'warning' : 'neutral'}
            className="max-md:top-0.5 max-md:right-0.5 lg:hidden"
          />
          {/* From `lg`, the number sits inline beside its word, where the row
            has room for it. */}
          <span aria-hidden className="hidden tabular-nums lg:inline">
            {formatPillCount(count, CORNER_COUNT_CAP)}
          </span>
        </>
      )}
      <span className="hidden lg:inline">{text}</span>
    </motion.button>
  );
}
