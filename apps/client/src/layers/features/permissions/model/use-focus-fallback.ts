import { useEffect, useRef, type FocusEvent, type RefObject } from 'react';

/**
 * Keeps a keyboard user's place when the thing they were on leaves the page: if
 * the focused element is removed, focus goes to the fallback instead of nowhere.
 * Spread the result on the element that wraps everything that can leave.
 *
 * @param fallback - Where focus goes; always in the page.
 */
export function useFocusFallback(fallback: RefObject<HTMLElement | null>) {
  const focused = useRef<Element | null>(null);

  useEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    // After a closing dialog has had its turn to hand focus back.
    setTimeout(() => {
      if (document.activeElement === document.body) fallback.current?.focus();
    });
  });

  return {
    onFocus: (event: FocusEvent) => {
      focused.current = event.target;
    },
    // React says nothing when it removes the focused element itself, so this is
    // only ever a person moving on.
    onBlur: () => {
      focused.current = null;
    },
  };
}
