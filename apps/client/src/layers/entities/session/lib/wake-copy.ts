/**
 * What a person reads about a chat's watches (spec `one-wake-and-watchers`
 * §8.4): the line above the composer, its button, a wake's header and queue
 * row, and the history line a watch leaves when it ends. A label and an app's
 * name are the mini app's words, always shown as plain text.
 *
 * @module entities/session/lib/wake-copy
 */
import type { WaitReason } from '@dorkos/shared/run-schemas';
import type { ChatWatch, EndedWatch } from '@dorkos/shared/wake-schemas';

/** The button on each row of the list. */
export const STOP_WAITING = 'Stop waiting';

/**
 * A deadline as a person reads it: the time today, else the day.
 *
 * @param at - Epoch ms.
 * @param now - Now, epoch ms.
 */
function wakeDeadline(at: number, now: number = Date.now()): string {
  const when = new Date(at);
  const sameDay = new Date(now).toDateString() === when.toDateString();
  return sameDay
    ? when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * The line above the composer for what the chat waits on, or `null` for nothing.
 *
 * @param watching - What the chat waits on, soonest deadline first.
 * @param now - Now, epoch ms.
 */
export function watchingLine(
  watching: readonly ChatWatch[],
  now: number = Date.now()
): string | null {
  const first = watching[0];
  if (!first) return null;
  if (watching.length > 1) {
    return `Waiting on ${watching.length} things · until ${wakeDeadline(first.notAfter, now)}`;
  }
  return first.appOn
    ? `Waiting on ${first.label} · until ${wakeDeadline(first.notAfter, now)}`
    : `Waiting on ${first.label}. ${first.appName} is off, so nothing can arrive.`;
}

/**
 * One row of the list: the label, and the deadline or why nothing can arrive.
 *
 * @param watch - The watch.
 * @param now - Now, epoch ms.
 */
export function watchRowDetail(watch: ChatWatch, now: number = Date.now()): string {
  return watch.appOn
    ? `${watch.appName} · until ${wakeDeadline(watch.notAfter, now)}`
    : `${watch.appName} is off, so nothing can arrive.`;
}

/** Why a waiting wake has not run yet, from its run (spec `turns-survive-restarts` §3.5). */
const WAIT_REASON: Record<WaitReason, string> = {
  chat_busy: 'after this turn',
  agent_busy: 'the agent is busy',
  machine_full: 'too many chats running',
  paused: 'the agent is paused',
  held_after_restart: 'held after a restart',
  source_deferred: 'trying again soon',
  account_out: 'no account is free',
  computer_not_ready: 'its computer needs a newer DorkOS',
  computer_away: 'its computer is away',
  computer_busy: 'its computer is catching up',
  moving: 'the agent is moving',
  bound_elsewhere: 'this chat stays on another computer',
};

/**
 * The line for wakes with no turn yet, or `null` for none, with why the first
 * one waits when its run says.
 *
 * @param count - How many.
 * @param reason - Why the first one waits, when known.
 */
export function waitingWakesLine(count: number, reason?: WaitReason | null): string | null {
  if (count <= 0) return null;
  const line = `${count} ${count === 1 ? 'wake' : 'wakes'} waiting to run`;
  return reason ? `${line} · ${WAIT_REASON[reason]}` : line;
}

/**
 * A wake's message header.
 *
 * @param appName - The mini app's name.
 */
export function wakeFromLine(appName: string): string {
  return `Wake from ${appName}`;
}

/**
 * A wake waiting in the queue behind the running turn.
 *
 * @param appName - The mini app's name.
 */
export function queuedWakeLine(appName: string): string {
  return `Wake from ${appName}, waiting for this turn to end`;
}

/**
 * The quiet history line a watch leaves when it ends.
 *
 * @param watch - The ended watch.
 */
export function endedWatchLine(watch: EndedWatch): string {
  switch (watch.endedBy) {
    case 'deadline':
      return `Stopped waiting on ${watch.label}. It reached its time limit.`;
    case 'person':
      return `You stopped waiting on ${watch.label}.`;
    case 'app':
      return `${watch.appName} stopped watching ${watch.label}.`;
    case 'app_removed':
      return `Stopped waiting on ${watch.label}. ${watch.appName} was removed.`;
  }
}
