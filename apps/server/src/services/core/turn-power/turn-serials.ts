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
 * Which turns of which chat a recorded level says everything about, from the space's own serials,
 * so a rename can tell a chat's later turn from a stale report (Security B3 on C23b part 3).
 */
export interface LevelTurns {
  /** The chat's first id, as the session registry knew it when the turn started. */
  readonly chat: string;
  /** The latest turn in the level. */
  readonly serial: number;
  /** The newest turn sent anywhere when the level last took a mark; at least {@link serial}. */
  readonly touched: number;
}

/**
 * The turns of a level a turn starting now records.
 *
 * @param chat - The chat's first id.
 * @param serial - The turn's serial.
 */
export function turnsAtStart(chat: string, serial: number): LevelTurns {
  return { chat, serial, touched: serial };
}

/**
 * The turns of a level that takes a mark now: no turn already sent supersedes the mark.
 *
 * @param turns - The level's turns, when known.
 */
export function turnsMarkedNow(turns: LevelTurns | undefined): LevelTurns | undefined {
  return turns && { ...turns, touched: nextTurnSerial };
}

/**
 * Whether `next` is a later turn of the same chat, started after everything in `held` was there.
 * Anything not known is not later.
 *
 * @param next - The level a rename brings.
 * @param held - The level the new id holds.
 */
export function isLaterTurn(next: LevelTurns | undefined, held: LevelTurns | undefined): boolean {
  return (
    next !== undefined &&
    held !== undefined &&
    next.chat === held.chat &&
    next.serial > held.touched
  );
}

/**
 * The turns of two levels merged into one, or `undefined` when they are not one chat's.
 *
 * @param a - One level's turns.
 * @param b - The other's.
 */
export function turnsOfBoth(
  a: LevelTurns | undefined,
  b: LevelTurns | undefined
): LevelTurns | undefined {
  if (a === undefined || b === undefined || a.chat !== b.chat) return undefined;
  return {
    chat: a.chat,
    serial: Math.max(a.serial, b.serial),
    touched: Math.max(a.touched, b.touched),
  };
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
