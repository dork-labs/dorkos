import {
  useEffect,
  useLayoutEffect,
  useRef,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
} from 'react';
import { useIsPresent } from 'motion/react';
import { QUIET_MS } from '@/layers/shared/model';

interface AskSlotProps extends ComponentPropsWithoutRef<'div'> {
  /** Read once, as the card appears: whether the person's own press brought it here. */
  takeFocus: () => boolean;
  /** The person clicked or pressed a key inside the card. */
  onPress?: () => void;
}

/**
 * The place a session draws its one waiting card. Its parent holds nothing else, and the card
 * fades itself in, so this never does.
 *
 * Focus moves to the card itself, never to one of its answers. Its letter keys then wait until the
 * keyboard has been quiet, like the page-wide Enter: the person may still be typing.
 */
export function AskSlot({ takeFocus, onPress, children, ...props }: AskSlotProps) {
  const present = useIsPresent();
  const slotRef = useRef<HTMLDivElement>(null);
  const movedFocus = useRef(false);
  const lastKeyAt = useRef(0);
  const wasQuiet = useRef(false);

  useEffect(() => {
    const listening = new AbortController();
    const options = { capture: true, signal: listening.signal } as const;
    lastKeyAt.current = performance.now();
    const onKey = () => {
      const now = performance.now();
      wasQuiet.current = now - lastKeyAt.current >= QUIET_MS;
      lastKeyAt.current = now;
    };
    window.addEventListener('keydown', onKey, options);
    // Keys pressed in another window are never seen here, so coming back waits.
    window.addEventListener('focus', () => (lastKeyAt.current = performance.now()), {
      signal: listening.signal,
    });
    return () => listening.abort();
  }, []);

  // A leaving card shrinks to nothing before the next one comes. Its place keeps the height until
  // then, or the chat would grow for a moment and pull a reader who scrolled up down to its end.
  useLayoutEffect(() => {
    const slot = slotRef.current;
    const place = slot?.parentElement;
    if (slot && place) place.style.minHeight = present ? '' : `${slot.offsetHeight}px`;
  }, [present]);

  useEffect(() => {
    if (!takeFocus()) return;
    movedFocus.current = true;
    slotRef.current
      ?.querySelector<HTMLElement>('[data-slot="ask-card"]')
      ?.focus({ preventScroll: true });
    // Only as it appears: what the press asked for has then happened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDownCapture = (event: KeyboardEvent) => {
    onPress?.();
    const isLetter = /^[ad]$/i.test(event.key);
    const isField = (event.target as Element).matches('input, textarea, select');
    if (isLetter && !isField && movedFocus.current && !wasQuiet.current) event.stopPropagation();
  };

  return (
    <div
      ref={slotRef}
      // A card on its way out takes no more answers.
      inert={!present}
      onClickCapture={onPress}
      onKeyDownCapture={onKeyDownCapture}
      {...props}
    >
      {children}
    </div>
  );
}
