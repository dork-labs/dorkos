import { act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * Answer an approval card with Enter. A tap or click counts only once the answers have been still
 * for a moment (`useStillAnswers`), and a test presses at once; there the keyboard always counts.
 *
 * @param answer - The answer button to press.
 */
export async function pressAnswer(answer: HTMLElement): Promise<void> {
  act(() => answer.focus());
  await userEvent.keyboard('{Enter}');
}
