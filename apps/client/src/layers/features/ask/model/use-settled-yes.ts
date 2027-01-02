/**
 * A new card waits a moment before it takes a yes.
 *
 * Checked inside the yes itself, so it holds for a click, a key and a shortcut alike. A refusal is
 * never held.
 *
 * @module features/ask/model/use-settled-yes
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { STILL_FOR_MS } from '@/layers/shared/model';

/** How often a card that is still fading in is read. */
const READ_EVERY_MS = 50;

/** Rounding, not a fade. */
const SLACK = 0.01;

/** How much of a card shows: its own opacity, and that of everything around it. */
function opacityOf(node: Element | null): number {
  let opacity = 1;
  for (let at = node; at; at = at.parentElement) {
    const own = Number.parseFloat(getComputedStyle(at).opacity);
    if (!Number.isNaN(own)) opacity *= own;
  }
  return opacity;
}

/** What {@link useSettledYes} hands back. */
export interface SettledYes {
  /** Goes on the card, so its fade can be read. */
  cardRef: RefObject<HTMLDivElement | null>;
  /** Whether a yes counts now. Call it inside the yes, never while drawing. */
  mayAllow: () => boolean;
  /** Whether the wait is over, for how the yes looks. {@link SettledYes.mayAllow} is what decides. */
  settled: boolean;
}

/**
 * Hold a yes until the card has been drawn in full, about the same requests, for
 * {@link STILL_FOR_MS}. A press counts only for the requests it started on.
 *
 * @param subject - What a yes would cover: the request's id, or every id in the group.
 */
export function useSettledYes(subject: string): SettledYes {
  const cardRef = useRef<HTMLDivElement>(null);
  const current = useRef(subject);
  const [shownFor, setShownFor] = useState<string | null>(null);
  const settledFor = useRef<string | null>(null);
  const changedAt = useRef(0);
  const lastOpacity = useRef(-1);
  // `null` as the subject: this press never counts.
  const press = useRef<{ subject: string | null; pointer: boolean } | null>(null);
  const pressMatches = useRef(true);

  const isSettled = useCallback(() => {
    if (settledFor.current === current.current) return true;
    const now = performance.now();
    const opacity = opacityOf(cardRef.current);
    if (opacity < SLACK || Math.abs(opacity - lastOpacity.current) > SLACK) {
      lastOpacity.current = opacity;
      changedAt.current = now;
    }
    if (now - changedAt.current < STILL_FOR_MS) return false;
    settledFor.current = current.current;
    return true;
  }, []);

  useLayoutEffect(() => {
    current.current = subject;
    settledFor.current = null;
    lastOpacity.current = -1;
    isSettled();
    const timer = setInterval(() => {
      if (!isSettled()) return;
      clearInterval(timer);
      setShownFor(subject);
    }, READ_EVERY_MS);
    return () => clearInterval(timer);
  }, [subject, isSettled]);

  useEffect(() => {
    const listening = new AbortController();
    const options = { capture: true, signal: listening.signal } as const;
    const onPointerDown = () => {
      // A press that lands before the card has settled was aimed at what was there before.
      press.current = { subject: isSettled() ? current.current : null, pointer: true };
      pressMatches.current = true;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) {
        // A held key is still the press it began as. Space clicks once, when it is let go; Enter
        // clicks again and again, and only its first click counts.
        if (event.key === 'Enter' || !press.current)
          press.current = { subject: null, pointer: false };
        return;
      }
      // Only these two click a button. Any other key leaves a held Space the press it is.
      if (event.key === 'Enter' || event.key === ' ')
        press.current = { subject: isSettled() ? current.current : null, pointer: false };
      pressMatches.current = true;
    };
    const onClick = (event: MouseEvent) => {
      const from = press.current;
      press.current = null;
      // A click with no count was made by a key, a screen reader or a tool. Only a key starts one.
      const started = event.detail === 0 && from?.pointer ? null : from;
      pressMatches.current =
        started === null ? event.detail === 0 : started.subject === current.current;
    };
    window.addEventListener('pointerdown', onPointerDown, options);
    window.addEventListener('keydown', onKeyDown, options);
    window.addEventListener('pointercancel', () => (press.current = null), options);
    window.addEventListener('click', onClick, options);
    return () => listening.abort();
  }, [isSettled]);

  const mayAllow = useCallback(() => pressMatches.current && isSettled(), [isSettled]);
  return { cardRef, mayAllow, settled: shownFor === subject };
}
