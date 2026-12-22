/**
 * Which turn a conversation is on: a number that changes each time a turn is sent on it. Kept
 * apart from the level record (`turn-levels.ts`) so a reader that only needs the turn's id, such
 * as the mark record (`mark-record.ts`), does not import the levels. Bounded, oldest first, like
 * the levels; a restart forgets every serial.
 *
 * @module services/core/turn-power/turn-serials
 */
/** How many conversations are remembered. */
const MEMORY = 10_000;

/** How many turns this process has sent on each conversation, so a per-turn count knows when a turn is new. */
const turnSerials = new Map<string, number>();
let nextTurnSerial = 0;

/**
 * Which turn a conversation is on: a number that changes each time a turn is
 * sent on it, or `undefined` when this process sent none. Lets a count kept per
 * turn tell one turn from the next without a hook of its own.
 *
 * @param sessionId - The id the turn was sent under.
 */
export function turnSerialOf(sessionId: string): number | undefined {
  return turnSerials.get(sessionId);
}

/**
 * Give a turn starting now its serial, under the id it was sent with AND the conversation's first
 * id, so a turn sent under a renamed id is the newest by either.
 *
 * @param ids - The id the turn was sent under and the conversation's first id.
 * @returns The new turn's serial.
 */
export function advanceTurnSerial(ids: readonly string[]): number {
  const serial = ++nextTurnSerial;
  for (const id of new Set(ids)) {
    turnSerials.delete(id);
    turnSerials.set(id, serial);
  }
  while (turnSerials.size > MEMORY) turnSerials.delete(turnSerials.keys().next().value!);
  return serial;
}

/**
 * Carry a conversation's serial to the id a runtime renamed it to mid-turn.
 *
 * @param from - The id the turn was sent under.
 * @param to - The id the runtime renamed the session to.
 */
export function aliasTurnSerial(from: string, to: string): void {
  const serial = turnSerials.get(from);
  if (serial !== undefined && from !== to) turnSerials.set(to, serial);
}
