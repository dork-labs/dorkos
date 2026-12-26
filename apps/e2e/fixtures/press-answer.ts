/**
 * Press an answer on an approval card the way a person does: once it has stopped moving.
 *
 * A card ignores a click that lands within 400ms of its answers moving, and an
 * Inbox that is still opening moves them. No person is that fast; Playwright is.
 *
 * @module fixtures/press-answer
 */
import { expect, type Locator } from '@playwright/test';

/** Longer than the card's own 400ms, plus the 100ms it may take to see a move. */
const STILL_FOR_MS = 600;

/**
 * Click an answer once it has been in one place for a moment.
 *
 * @param answer - The answer's button.
 */
export async function pressAnswer(answer: Locator): Promise<void> {
  // Scrolled first: the click would scroll to it, and that is a move too.
  await answer.scrollIntoViewIfNeeded();
  let place = '';
  let since = 0;
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await answer.boundingBox());
        if (now !== place) {
          place = now;
          since = Date.now();
        }
        return Date.now() - since;
      },
      { intervals: [50] }
    )
    .toBeGreaterThan(STILL_FOR_MS);
  await answer.click();
}
