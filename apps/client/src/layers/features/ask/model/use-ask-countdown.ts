/**
 * The time left on an approval card, for one request or for a group of them.
 *
 * @module features/ask/model/use-ask-countdown
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** When one request runs out, as the server sent it. */
export interface AskClock {
  /** The interaction id. */
  id: string;
  /** The full budget, in ms. Absent draws no countdown. */
  timeoutMs?: number;
  /** When the server started the budget, in epoch ms. */
  startedAt?: number;
  /** Ms left when this was sent, on a reconnect. It wins over `startedAt`. */
  remainingMs?: number;
  /** The server already reports it as waiting, with no countdown left. */
  parked?: boolean;
}

/** What {@link useAskCountdown} hands back. */
export interface AskCountdown {
  /** Seconds until the first request still counting runs out; `null` when none has a clock. */
  secondsLeft: number | null;
  /** Nothing counts down any more, and the agent waits for an answer. */
  parked: boolean;
  /** The last countdown ended while this card was up. */
  ranOut: boolean;
  /** That request's full budget, for the bar. */
  timeoutMs?: number;
  /** How much of its budget was spent when it was first drawn. */
  elapsedMs: number;
  /** When it runs out, in epoch ms: a new one is a new bar. */
  expiresAt: number | null;
}

/** What defines one deadline. A changed one is read against the clock again. */
const clockKey = ({ id, timeoutMs, startedAt, remainingMs }: AskClock) =>
  [id, timeoutMs, startedAt, remainingMs].join('/');

const secondsUntil = (expiresAt: number, now: number) =>
  Math.max(0, Math.ceil((expiresAt - now) / 1000));

/**
 * Count down to the first of `clocks` to run out.
 *
 * A request already out of time is left out while another still counts. A clock
 * read while drawing would restart a countdown already running, so each deadline
 * is read against the clock once, when it first appears.
 *
 * @param clocks - The requests on the card.
 * @param stopped - The card is answered, so nothing counts.
 */
export function useAskCountdown(clocks: readonly AskClock[], stopped = false): AskCountdown {
  const [now, setNow] = useState(() => Date.now());
  const [firstSeen, setFirstSeen] = useState<Readonly<Record<string, number>>>(() =>
    Object.fromEntries(clocks.map((clock) => [clockKey(clock), now]))
  );

  const drawn = clocks.map(clockKey).join('\n');
  const mountedRef = useRef(false);
  useLayoutEffect(() => {
    if (!mountedRef.current) {
      // The first ones were read by the `useState` above.
      mountedRef.current = true;
      return;
    }
    const at = Date.now();
    setNow(at);
    setFirstSeen((seen) =>
      Object.fromEntries(drawn.split('\n').map((key) => [key, seen[key] ?? at]))
    );
  }, [drawn]);

  const running = clocks.flatMap((clock) => {
    const { timeoutMs, startedAt, remainingMs, parked } = clock;
    if (!timeoutMs || parked === true) return [];
    const seenAt = firstSeen[clockKey(clock)] ?? now;
    const expiresAt =
      remainingMs !== undefined
        ? seenAt + remainingMs
        : startedAt
          ? startedAt + timeoutMs
          : seenAt + timeoutMs;
    return expiresAt > now ? [{ expiresAt, timeoutMs }] : [];
  });
  const soonest = running.reduce<(typeof running)[number] | undefined>(
    (first, clock) => (first && first.expiresAt <= clock.expiresAt ? first : clock),
    undefined
  );
  const expiresAt = soonest?.expiresAt ?? null;

  // The bar is a CSS animation over the full budget, so it starts from where the
  // budget was when this deadline first showed, and never moves after that.
  const [shown, setShown] = useState({ expiresAt, at: now });
  if (shown.expiresAt !== expiresAt) setShown({ expiresAt, at: now });

  const counting = !stopped && expiresAt !== null;
  useEffect(() => {
    if (!counting) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [counting]);

  const hasClock = clocks.some(({ timeoutMs, parked }) => parked === true || !!timeoutMs);
  if (stopped || soonest === undefined) {
    const parked = !stopped && hasClock;
    const ranOut = parked && clocks.some((clock) => !!clock.timeoutMs && clock.parked !== true);
    return { secondsLeft: null, parked, ranOut, elapsedMs: 0, expiresAt: null };
  }
  const { timeoutMs } = soonest;
  return {
    secondsLeft: secondsUntil(soonest.expiresAt, now),
    parked: false,
    ranOut: false,
    timeoutMs,
    elapsedMs: Math.min(timeoutMs, Math.max(0, timeoutMs - (soonest.expiresAt - shown.at))),
    expiresAt,
  };
}
