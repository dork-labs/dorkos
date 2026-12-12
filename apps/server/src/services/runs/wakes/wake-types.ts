/**
 * The wake store's words: a registration as the store answers it, its limits,
 * the moves it may make, and the errors it refuses with (spec
 * `one-wake-and-watchers` §4).
 *
 * @module services/runs/wakes/wake-types
 */
import {
  WAKE_END_CAUSES_BY_STATE,
  type WakeRegistrationRow,
  type WAKE_ASKERS,
  type WAKE_END_CAUSES,
  type WAKE_REGISTRATION_STATES,
} from '@dorkos/db';

/** A registration's state (§4.2). */
export type WakeState = (typeof WAKE_REGISTRATION_STATES)[number];

/** A state a registration never leaves. */
export type WakeEndState = Exclude<WakeState, 'active'>;

/** What ended a registration (§4.1). */
export type WakeEndCause = (typeof WAKE_END_CAUSES)[number];

/** Who asked for a registration (§4.1). */
export type WakeAsker = (typeof WAKE_ASKERS)[number];

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** The limits of §4.4 that the store holds. */
export const WAKE_LIMITS = {
  /** Active registrations in one chat, every mini app's together. */
  activePerChat: 20,
  /** Active registrations one mini app holds. */
  activePerExtension: 500,
  /** The deadline when none is asked for, after `create`. */
  defaultDeadlineMs: 7 * DAY_MS,
  /** The latest a deadline may be, after `create`. */
  maxDeadlineMs: 30 * DAY_MS,
  /** The soonest a deadline may be, after `create`. */
  minDeadlineMs: MINUTE_MS,
  /** A label's most characters. */
  labelMaxChars: 80,
  /** A `watches` reference's most characters; a longer one is kept as none. */
  watchesMaxChars: 200,
  /** Fires one registration may have in any rolling hour. */
  firesPerHour: 30,
} as const;

/** The window {@link WAKE_LIMITS.firesPerHour} is counted over. */
export const FIRE_RATE_WINDOW_MS = 60 * MINUTE_MS;

/**
 * Why the store refused (§4.4, §5.1). A later layer maps each to the
 * `WakeError` a mini app sees.
 *
 * - `limit_reached`: a chat or a mini app holds as many active registrations as it may.
 * - `invalid_input`: a label, a deadline or a move breaks §4.1, §4.2 or §4.4.
 * - `not_found`: no registration with that id (held by that mini app, when one is named).
 * - `ended`: the registration is in an end state, which never moves.
 * - `rate_limited`: a registration has had all the fires it may in the last
 *   rolling hour.
 * - `moved`: the registration moved to another chat twice while a fire waited
 *   for its chat's lock. Nothing was saved; firing again is safe.
 */
export type WakeStoreErrorCode =
  'limit_reached' | 'invalid_input' | 'not_found' | 'ended' | 'rate_limited' | 'moved';

/** A refusal by the wake store. Nothing was written. */
export class WakeStoreError extends Error {
  /**
   * Refuse with a code and plain words.
   *
   * @param code - Why, as a later layer matches it.
   * @param message - What was wrong, in plain words.
   */
  constructor(
    readonly code: WakeStoreErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'WakeStoreError';
  }
}

/** A registration, as the store answers it. Times are as stored: epoch ms or ISO 8601. */
export interface WakeRegistration {
  id: string;
  /** The chat to wake, by its canonical key. */
  sessionId: string;
  extensionId: string;
  label: string;
  /** What it watches, as a canonical entity reference, or `null`. */
  watchesRef: string | null;
  /** Epoch ms. */
  notAfter: number;
  once: boolean;
  askedByAgentId: string | null;
  askedByRunId: string | null;
  askedByBackgroundWorkId: string | null;
  askedBy: WakeAsker;
  state: WakeState;
  endedBy: WakeEndCause | null;
  fireCount: number;
  /** Epoch ms, or `null` before its first fire. */
  lastFiredAt: number | null;
  createdAt: string;
  endedAt: string | null;
}

/** What {@link WakeStore.create} takes: move 1 of §4.2. */
export interface NewWakeRegistration {
  /** The chat to wake, by its canonical key: from the tool call's chat, never from a mini app. */
  sessionId: string;
  extensionId: string;
  /** 1 to 80 characters, one line. */
  label: string;
  /** What it watches; kept only when it reads as an entity reference. */
  watches?: string | null;
  /** Epoch ms; seven days after now when absent. */
  notAfter?: number;
  once?: boolean;
  askedByAgentId?: string | null;
  askedByRunId?: string | null;
  askedByBackgroundWorkId?: string | null;
  /** `tool_call` when absent. */
  askedBy?: WakeAsker;
}

/** Which registrations {@link WakeStore.list} reads. Every field narrows; none reads all. */
export interface WakeListFilter {
  extensionId?: string;
  sessionId?: string;
  states?: readonly WakeState[];
}

/**
 * Whether the store may move a registration from `from` to `to` for `by`
 * (§4.2): only out of `active`, and only with a cause the end state allows.
 * The end states never move.
 *
 * @param from - Its state now.
 * @param to - The state asked for.
 * @param by - What ends it.
 */
export function canMoveWake(from: WakeState, to: WakeState, by: WakeEndCause): boolean {
  if (from !== 'active' || to === 'active') return false;
  return (WAKE_END_CAUSES_BY_STATE[to] as readonly string[]).includes(by);
}

/**
 * A stored row as the store answers it.
 *
 * @param row - The row.
 */
export function toWakeRegistration(row: WakeRegistrationRow): WakeRegistration {
  return {
    id: row.id,
    sessionId: row.sessionId,
    extensionId: row.extensionId,
    label: row.label,
    watchesRef: row.watchesRef,
    notAfter: row.notAfter,
    once: row.once,
    askedByAgentId: row.askedByAgentId,
    askedByRunId: row.askedByRunId,
    askedByBackgroundWorkId: row.askedByBackgroundWorkId,
    askedBy: row.askedBy,
    state: row.state,
    endedBy: row.endedBy,
    fireCount: row.fireCount,
    lastFiredAt: row.lastFiredAt,
    createdAt: row.createdAt,
    endedAt: row.endedAt,
  };
}
