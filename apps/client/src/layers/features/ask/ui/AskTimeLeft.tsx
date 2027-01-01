import type { AskCountdown } from '../model/use-ask-countdown';
import { ASK_PARKED_LABEL, formatCountdown } from '../lib/format-time-left';
import { AskCard, URGENT_AT_S, WARN_AT_S } from './AskCard';

/**
 * The bar and the words beside it. The bar is decoration; the accessible countdown is the text, so
 * it is there from the start. Out of time, the bar goes and the words say the agent is waiting.
 */
export function AskTimeLeft({ countdown }: { countdown: AskCountdown }) {
  const { secondsLeft, parked, timeoutMs, elapsedMs, expiresAt } = countdown;
  if (secondsLeft === null && !parked) return null;
  return (
    <AskCard.Countdown
      // A new deadline is a new bar: moving a running animation restarts it.
      key={expiresAt}
      secondsLeft={secondsLeft}
      timeoutMs={timeoutMs}
      elapsedMs={elapsedMs}
      label={secondsLeft === null ? ASK_PARKED_LABEL : `${formatCountdown(secondsLeft)} remaining`}
    />
  );
}

/**
 * The warnings a screen reader hears as time runs down. Bands rather than exact seconds, so the
 * sentence stays to be read again and a skipped second still gets it. Keep it mounted for as long
 * as the card is, or a warning written as the card settles is removed before it is read.
 *
 * The answer itself is announced by the transcript (`use-approval-announcer`), which outlives the card.
 */
export function AskTimeAnnouncer({ countdown }: { countdown: AskCountdown }) {
  const { secondsLeft, ranOut } = countdown;
  const announcement = ranOut
    ? 'Nobody answered. The agent is waiting for you.'
    : secondsLeft === null
      ? ''
      : secondsLeft <= URGENT_AT_S
        ? 'One minute left to answer.'
        : secondsLeft <= WARN_AT_S
          ? 'Two minutes left to answer.'
          : '';
  return (
    <span role="status" aria-live="assertive" aria-atomic="true" className="sr-only">
      {announcement}
    </span>
  );
}
