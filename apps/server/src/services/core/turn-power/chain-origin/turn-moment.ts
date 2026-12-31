/**
 * Which stretch of which turn a chat is in: a key that changes when a turn starts, when any message
 * is delivered into it, and that is gone once it ends. A yes a person gives for "the rest of this
 * turn" is kept against it, so it lapses by itself (`core/prompts/team-write-turn-yes.ts`).
 *
 * Kept in memory only and bounded, oldest first: a restart ends every stretch.
 *
 * @module services/core/turn-power/chain-origin/turn-moment
 */
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { primaryOf } from '../continuation-hold.js';
import { turnSerialOf } from '../turn-serials.js';

/** How many chats are remembered. */
const MEMORY = 10_000;

/** What is known of one chat's latest turn. */
interface Moment {
  /** How many messages reached the chat's turns, ever. */
  readonly delivered: number;
  /** The serial of the last turn that ended. */
  readonly ended: number | undefined;
  /** Whether a schedule or a heartbeat started the latest turn. */
  readonly startedAs: 'schedule' | 'heartbeat' | undefined;
}

const NONE: Moment = { delivered: 0, ended: undefined, startedAs: undefined };

const moments = new Map<string, Moment>();

function change(sessionId: string, next: Partial<Moment>): void {
  const chat = primaryOf(sessionId);
  const now = { ...(moments.get(chat) ?? NONE), ...next };
  moments.delete(chat);
  moments.set(chat, now);
  if (moments.size > MEMORY) moments.delete(moments.keys().next().value!);
}

/**
 * The stretch a chat is in now, or `undefined` when no turn of it is running that this process
 * started.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function turnMomentOf(sessionId: string): string | undefined {
  const chat = primaryOf(sessionId);
  const serial = turnSerialOf(chat);
  const moment = moments.get(chat);
  if (serial === undefined || !moment || moment.ended === serial) return undefined;
  return `${chat}#${serial}.${moment.delivered}`;
}

/**
 * The turn a chat is on, or was last on, whatever was delivered into it; `undefined` when this
 * process sent none.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function turnKeyOf(sessionId: string): string | undefined {
  const chat = primaryOf(sessionId);
  const serial = turnSerialOf(chat);
  return serial === undefined ? undefined : `${chat}#${serial}`;
}

/**
 * Whether a schedule or a heartbeat started the chat's latest turn, or `undefined` for neither.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function turnStartedAs(sessionId: string): 'schedule' | 'heartbeat' | undefined {
  return moments.get(primaryOf(sessionId))?.startedAs;
}

/**
 * Note that a message reached a chat's turn, however it was delivered.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function noteTurnDelivery(sessionId: string): void {
  change(sessionId, { delivered: (moments.get(primaryOf(sessionId))?.delivered ?? 0) + 1 });
}

/**
 * Note a turn that just started, and that it ended once its events stop. The runtime's own
 * generator is handed back, so the turn's consumer waits on nothing new.
 *
 * @param sessionId - The id the turn was sent under.
 * @param opts - The options it was started with.
 * @param events - The turn's events, straight from the runtime.
 */
export function followTurn<T>(
  sessionId: string,
  opts: MessageOpts | undefined,
  events: AsyncGenerator<T>
): AsyncGenerator<T> {
  const place = opts?.contextPlace;
  change(sessionId, {
    startedAs: place === 'task' ? 'schedule' : place === 'heartbeat' ? 'heartbeat' : undefined,
  });
  const serial = turnSerialOf(primaryOf(sessionId));
  // Serials only grow, so an older turn that finishes late never reads as the newest one's end.
  const end = () => {
    const last = moments.get(primaryOf(sessionId))?.ended ?? 0;
    if (serial !== undefined && serial > last) change(sessionId, { ended: serial });
  };
  const { next, return: stop, throw: fail } = events;
  events.next = (...args) => {
    const step = next.apply(events, args);
    step.then((result) => void (result.done && end()), end);
    return step;
  };
  events.return = (value) => {
    end();
    return stop.call(events, value);
  };
  events.throw = (error) => {
    end();
    return fail.call(events, error);
  };
  return events;
}
