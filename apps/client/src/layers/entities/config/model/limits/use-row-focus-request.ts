/**
 * How a limit row in the Control Center takes focus when a waiting line in a
 * chat asked for it (`openControlCenterAt`, DOR-3441).
 *
 * @module entities/config/model/limits/use-row-focus-request
 */
import { useEffect, useRef, type RefObject } from 'react';
import { useAppStore, type ControlCenterRow } from '@/layers/shared/model';

/**
 * Scroll a row into view and focus its number field once, when the Control
 * Center was opened at it.
 *
 * @param row - The row this is.
 * @param options - `answers`: whether this copy of the row takes the request
 *   (the Control Center's does, Settings' never does). `shown`: whether the row
 *   is drawn yet; a request waits until it is.
 * @returns The ref for the row's outer element.
 */
export function useRowFocusRequest(
  row: ControlCenterRow,
  { answers, shown }: { answers: boolean; shown: boolean }
): RefObject<HTMLDivElement | null> {
  const requested = useAppStore(
    (s) => answers && s.controlCenterOpen && s.controlCenterFocus === row
  );
  const clearFocus = useAppStore((s) => s.clearControlCenterFocus);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!requested || !shown) return;
    const input = rowRef.current?.querySelector('input');
    if (!input) return;
    input.scrollIntoView?.({ block: 'center' });
    input.focus();
    clearFocus();
  }, [requested, shown, clearFocus]);

  return rowRef;
}
