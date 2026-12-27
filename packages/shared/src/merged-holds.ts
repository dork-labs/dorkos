/**
 * What a merged chat row keeps of what its turns left on it, when a rename joins two rows: the
 * holds (DOR-4593), the latest turn's teammates (DOR-5752) and how an agent's launch started
 * (`spin_off_start`). Each merge keeps the stricter of the two, so a rename never loosens a chat.
 *
 * Shared because both sides of the computer wall apply it (spec `computer-side-starts-alone`,
 * C23b): the computer merges the session row a rename joins, the space reads and merges the holds
 * on it. Pure: values in, values out, no I/O and no state.
 *
 * @module shared/merged-holds
 */
import type {
  TeammateOrigin,
  TurnPermissionBound,
  TurnPermissionCeiling,
} from './agent-runtime.js';
import { ceilingHoldsForOutsider, mergeTeammateOrigins } from './permission-semantics.js';
import { TurnPermissionCeilingSchema } from './turn-port.js';

/**
 * What a merged chat row keeps of the holds (DOR-4593): held if either row was, and a stranger's
 * if either was, or if either is not known. Only two vouched rows stay vouched. A held row's limit
 * is kept only when no other held row says something else.
 *
 * @param a - One row's holds.
 * @param b - The other row's holds.
 */
export function mergedHolds(a: RowHolds, b: RowHolds): RowHolds {
  const held = [a, b].filter((row) => row.lastTurnHeld === true);
  const limits = new Set(held.map((row) => row.lastTurnLimit));
  return {
    lastTurnHeld: held.length > 0 ? true : (a.lastTurnHeld ?? b.lastTurnHeld),
    lastTurnLimit: limits.size === 1 ? [...limits][0]! : null,
    bridgedSender: mergedSender(a.bridgedSender, b.bridgedSender),
  };
}

/**
 * Whose words two joined chats hold: a stranger's if either does, vouched for only if both are,
 * else not known.
 *
 * @param a - One chat's record.
 * @param b - The other's.
 */
export function mergedSender(
  a: RowHolds['bridgedSender'],
  b: RowHolds['bridgedSender']
): RowHolds['bridgedSender'] {
  if (a === 'stranger' || b === 'stranger') return 'stranger';
  return a === 'vouched' && b === 'vouched' ? 'vouched' : null;
}

/** The holds one chat row keeps. */
interface RowHolds {
  lastTurnHeld: boolean | null;
  lastTurnLimit: string | null;
  bridgedSender: 'vouched' | 'stranger' | null;
}

/** A held turn that started with no limit, as `last_turn_limit` keeps it. */
const NO_LIMIT = 'none';

/**
 * A turn's limit as its chat's row keeps it.
 *
 * @param ceiling - The ceiling the turn started with, if any.
 * @param own - What the start itself held the turn to, beside the ceiling, if anything.
 */
export function storedLimitOf(
  ceiling: TurnPermissionCeiling | undefined,
  own?: TurnPermissionBound
): string {
  if (ceiling === undefined) return own === undefined ? NO_LIMIT : JSON.stringify(own);
  // A held turn's limit is the hold: a second bound beside an empty list would replace it.
  if (own === undefined || ceilingHoldsForOutsider(ceiling)) return JSON.stringify(ceiling);
  const bounds: readonly unknown[] = Array.isArray(ceiling) ? ceiling : [ceiling];
  const said = bounds.some((bound) => JSON.stringify(bound) === JSON.stringify(own));
  return JSON.stringify(said ? ceiling : [...bounds, own]);
}

/**
 * What a turn that carries on a held one starts with, from the row's `last_turn_limit`: that
 * turn's own limit. `undefined` when the turn must be held to the runtime's default instead: the
 * held turn was itself (a stranger started it), or its limit is not known or cannot be read.
 *
 * @param stored - The row's `last_turn_limit`.
 */
export function limitToCarryOn(
  stored: string | null
): { permissionCeiling?: TurnPermissionCeiling } | undefined {
  if (stored === null) return undefined;
  if (stored === NO_LIMIT) return {};
  try {
    const parsed = TurnPermissionCeilingSchema.safeParse(JSON.parse(stored));
    if (!parsed.success || ceilingHoldsForOutsider(parsed.data)) return undefined;
    return { permissionCeiling: parsed.data };
  } catch {
    return undefined;
  }
}

/**
 * One row's kept teammates, or `undefined` when the text is not a list of `{ roomId, authorId }`.
 *
 * @param json - The row's `last_turn_teammates`.
 */
export function parseTeammates(json: string): readonly TeammateOrigin[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const origins = parsed.filter(
    (entry): entry is TeammateOrigin =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as TeammateOrigin).roomId === 'string' &&
      typeof (entry as TeammateOrigin).authorId === 'string'
  );
  return origins.length === parsed.length
    ? origins.map(({ roomId, authorId }) => ({ roomId, authorId }))
    : undefined;
}

/**
 * Both rows' kept teammates (DOR-5752), so a rename never drops a teammate's limit. A list that
 * cannot be read is kept as it is, so a wake that reads it is held (`storedTeammatesOf`).
 *
 * @param a - One row's `last_turn_teammates`.
 * @param b - The other row's.
 */
export function mergedTeammates(a: string | null, b: string | null): string | null {
  if (a === null || b === null || a === b) return a ?? b;
  const [left, right] = [parseTeammates(a), parseTeammates(b)];
  if (left === undefined) return a;
  if (right === undefined) return b;
  return JSON.stringify(mergeTeammateOrigins(left, right) ?? []);
}

/**
 * What a merged chat row keeps of how an agent's launch started (`spin_off_start`): `cleared`
 * when either row was, else the destination's, else the source's, as `launch_origin` is kept.
 *
 * @param destination - The value under the id the chat is renamed to.
 * @param source - The value under the id it is renamed from.
 */
export function mergedSpinOffStart(
  destination: SpinOffStart | null,
  source: SpinOffStart | null
): SpinOffStart | null {
  if (destination === 'cleared' || source === 'cleared') return 'cleared';
  return destination ?? source;
}

/** How an agent's launch started, as `session_metadata.spin_off_start` records it. */
type SpinOffStart = 'clean' | 'carried' | 'cleared' | 'legacy';

/** How many chats a write cache remembers; the oldest go first. */
export const WRITTEN_MAX = 10_000;

/**
 * Keep one chat's value, the oldest dropped first.
 *
 * @param map - The cache.
 * @param key - The chat.
 * @param value - Its value.
 */
export function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > WRITTEN_MAX) map.delete(map.keys().next().value as string);
}
