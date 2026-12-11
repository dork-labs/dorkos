/**
 * Follow a source of changes, calling back once per burst. Moved out of
 * `extension-manager.ts` (Hard Rule 9), where the project registry's changes
 * ask for one re-scan per burst of new folders.
 *
 * @module services/extensions/boot/debounced-follow
 */

/**
 * Subscribe to `onChange`, and call `settled` once a burst of changes has been
 * quiet for `debounceMs`. The timer never holds the process open.
 *
 * @param onChange - Subscribes a listener; returns its unsubscribe.
 * @param debounceMs - How long a burst must be quiet.
 * @param settled - Called once per burst.
 * @returns Stops following, and drops a call still waiting.
 */
export function followDebounced(
  onChange: (listener: () => void) => () => void,
  debounceMs: number,
  settled: () => void
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const unsubscribe = onChange(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      settled();
    }, debounceMs);
    timer.unref?.();
  });
  return () => {
    if (timer) clearTimeout(timer);
    unsubscribe();
  };
}
