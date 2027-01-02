import { beforeEach, vi } from 'vitest';

/** Longer than a new card waits before it takes a yes. */
const STEP_MS = 1000;

/**
 * Run the page's clock fast, so a card counts as drawn for a moment by the first press on it. For
 * tests of what an answer sends: the wait itself is tested on the real cards
 * (`SessionAsks.one-at-a-time.test.tsx`).
 *
 * Call it once at the top of the file. It is undone after each test.
 *
 * @module test-helpers/settled-yes
 */
export function settleCardsAtOnce() {
  beforeEach(() => {
    let now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += STEP_MS));
    return () => clock.mockRestore();
  });
}
