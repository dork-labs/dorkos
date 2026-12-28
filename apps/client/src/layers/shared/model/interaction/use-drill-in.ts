import { useCallback, useState } from 'react';

/** Options for {@link useDrillIn}. */
interface UseDrillInOptions {
  /** Whether the layout is showing one thing at a time (a phone). */
  isMobile: boolean;
  /** The item a link named, or null when nothing was named and the list leads. */
  linkedValue: string | null;
}

/** What {@link useDrillIn} returns. */
interface DrillIn {
  /** True when the phone shows an item's page rather than the list. */
  isDrilledIn: boolean;
  /** Which way the last move went, for the slide. */
  direction: 'forward' | 'backward';
  /** Show the active item's page. */
  drillIn: () => void;
  /** Go back to the list. */
  goBack: () => void;
}

/**
 * Whether a phone's list-and-page layout shows the list or a page.
 *
 * It starts on the list, unless a link named an item: `?settings=permissions`
 * asked for that page, so landing on the list would drop what was asked. A new
 * link while the layout is open is followed too, once, so Back still works.
 *
 * Adjusts state during render (as `useDialogTabState` does), so a linked page
 * never paints one frame of the list first.
 *
 * @param options - See {@link UseDrillInOptions}.
 */
export function useDrillIn({ isMobile, linkedValue }: UseDrillInOptions): DrillIn {
  const [drilledIn, setDrilledIn] = useState(linkedValue !== null);
  const [direction, setDirection] = useState<'forward' | 'backward'>('forward');
  const [prevLinkedValue, setPrevLinkedValue] = useState(linkedValue);

  if (linkedValue !== prevLinkedValue) {
    setPrevLinkedValue(linkedValue);
    if (linkedValue !== null) {
      setDirection('forward');
      setDrilledIn(true);
    }
  }

  const drillIn = useCallback(() => {
    setDirection('forward');
    if (isMobile) setDrilledIn(true);
  }, [isMobile]);

  const goBack = useCallback(() => {
    setDirection('backward');
    setDrilledIn(false);
  }, []);

  // Drill-in is a phone idea, so a desktop viewport simply is not drilled in:
  // derived, rather than reset from an effect.
  return { isDrilledIn: isMobile && drilledIn, direction, drillIn, goBack };
}
