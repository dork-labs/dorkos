/**
 * The one deadline for an ended run's background work: at most
 * {@link SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS} (four hours) after the run
 * ended. Every place that asks whether that deadline has passed asks here, so
 * a helper's tool call, a stop after the end and a background rules copy can
 * never disagree on it (lead ruling 8).
 *
 * The comparison is the home's alone. Both moments are on one clock the home
 * reads (the run store's stamps, or the home's steady clock for a rules
 * copy); a computer's report or clock never moves it. It lives beside the
 * constant it reads, outside `services/`, because the runs, the tools port and
 * the hub relay all ask it, and no one of those domains may import another.
 *
 * @module config/background-deadline
 */
import { SESSIONS } from './constants.js';

/**
 * Whether the deadline after a run ended has passed.
 *
 * @param endedAtMs - When the run ended, in milliseconds on the home's clock.
 * @param nowMs - Now, in milliseconds on the same clock.
 */
export function backgroundDeadlinePassed(endedAtMs: number, nowMs: number): boolean {
  return nowMs - endedAtMs > SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS;
}

/**
 * The milliseconds left until that deadline, never below zero.
 *
 * @param endedAtMs - When the run ended, in milliseconds on the home's clock.
 * @param nowMs - Now, in milliseconds on the same clock.
 */
export function backgroundTimeLeftMs(endedAtMs: number, nowMs: number): number {
  return Math.max(0, endedAtMs + SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS - nowMs);
}
