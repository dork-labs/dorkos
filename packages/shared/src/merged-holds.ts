/**
 * What a merged chat row keeps of what its turns left on it, when a rename joins two rows: the
 * holds (DOR-4593), the latest turn's teammates (DOR-5752) and how an agent's launch started
 * (`spin_off_start`). Each merge keeps the stricter of the two, so a rename never loosens a chat.
 * Also how two bounds a turn is carried on under are joined ({@link bothHold}), by the same rule.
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
import {
  ceilingBounds,
  ceilingHoldsForOutsider,
  ceilingIsByKey,
  mergeTeammateOrigins,
} from './permission-semantics.js';
import { TurnPermissionCeilingSchema } from './turn-port.js';

/**
 * What a merged chat row keeps of the holds (DOR-4593): held if either row was, and a stranger's
 * if either was, or if either is not known. Only two vouched rows stay vouched. A held row's limit
 * is kept only when no other held row says something else. The limits of the keys that started
 * either row's turn ({@link keyLimitOf}) are kept beside it.
 *
 * @param a - One row's holds.
 * @param b - The other row's holds.
 */
export function mergedHolds(a: RowHolds, b: RowHolds): RowHolds {
  const held = [a, b].filter((row) => row.lastTurnHeld === true);
  const limits = new Set(held.map((row) => row.lastTurnLimit));
  const byKey = joinCeilings(keyLimitOf(a.lastTurnLimit), keyLimitOf(b.lastTurnLimit));
  const limit = limits.size === 1 ? [...limits][0]! : null;
  return {
    lastTurnHeld: held.length > 0 ? true : (a.lastTurnHeld ?? b.lastTurnHeld),
    lastTurnLimit: held.length === 0 ? storedOrNone(byKey) : withKeyLimitKept(limit, byKey),
    bridgedSender: mergedSender(a.bridgedSender, b.bridgedSender),
  };
}

/**
 * Whose words a chat holds, as its row's `bridged_sender` keeps it: `vouched` and `stranger` for a
 * chat a Telegram or Slack binding started, `carried` for a chat that continues one whose sender
 * was not vouched for.
 */
export type BridgedSender = 'vouched' | 'stranger' | 'carried';

/** When a kept sender counts as outside words: never, only on a binding's chat, or always. */
type SenderCounts = 'never' | 'on-its-connection' | 'always';

/** What each value says. A new value does not compile until it has an answer here. */
const SENDER_COUNTS: Record<BridgedSender, SenderCounts> = {
  vouched: 'never',
  stranger: 'on-its-connection',
  carried: 'always',
};

/**
 * When a row's kept sender counts as outside words. Every reader asks this, so a value written by
 * a newer version, which this one does not know, always counts.
 *
 * @param sender - The row's `bridged_sender`; `null` when nothing is recorded.
 */
export function senderCounts(sender: string | null | undefined): SenderCounts {
  if (sender === null || sender === undefined) return 'never';
  return Object.hasOwn(SENDER_COUNTS, sender) ? SENDER_COUNTS[sender as BridgedSender] : 'always';
}

/**
 * Whose words two joined chats hold: carried ones if either does, else a stranger's if either does,
 * vouched for only if both are, else not known.
 *
 * @param a - One chat's record.
 * @param b - The other's.
 */
export function mergedSender(
  a: RowHolds['bridgedSender'],
  b: RowHolds['bridgedSender']
): RowHolds['bridgedSender'] {
  if (senderCounts(a) === 'always' || senderCounts(b) === 'always') return 'carried';
  if (a === 'stranger' || b === 'stranger') return 'stranger';
  return a === 'vouched' && b === 'vouched' ? 'vouched' : null;
}

/** The holds one chat row keeps. */
interface RowHolds {
  lastTurnHeld: boolean | null;
  lastTurnLimit: string | null;
  bridgedSender: BridgedSender | null;
}

/** What a chat that continues another starts with on its row; empty when nothing is to be kept. */
export interface MovedChatRecord {
  lastTurnHeld?: true;
  lastTurnLimit?: string;
  lastTurnTeammates?: string;
  bridgedSender?: BridgedSender;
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
 * turn's own limit. `holds` when the turn must be held to the runtime's default as well: the held
 * turn was itself (a stranger started it), or its limit is not known or cannot be read.
 *
 * @param stored - The row's `last_turn_limit`.
 */
export function limitToCarryOn(stored: string | null): {
  holds: boolean;
  permissionCeiling?: TurnPermissionCeiling;
} {
  if (stored === null) return { holds: true };
  if (stored === NO_LIMIT) return { holds: false };
  try {
    const parsed = TurnPermissionCeilingSchema.safeParse(JSON.parse(stored));
    if (!parsed.success) return { holds: true };
    if (!ceilingHoldsForOutsider(parsed.data)) {
      return { holds: false, permissionCeiling: parsed.data };
    }
    const bounds = Array.isArray(parsed.data) ? (parsed.data as TurnPermissionBound[]) : [];
    const own = bounds.filter((bound) => bound !== 'runtime-default');
    return { holds: true, ...(own.length > 0 ? { permissionCeiling: own } : {}) };
  } catch {
    return { holds: true };
  }
}

/**
 * Whether a row's kept limit carries the key record (`TurnPermissionLevel.byKey`).
 *
 * @param stored - The row's `last_turn_limit`.
 */
export function limitIsByKey(stored: string | null): boolean {
  return keyLimitOf(stored) !== undefined;
}

/**
 * The limit of the key that started a chat's latest turn, from its row's `last_turn_limit`: the
 * bounds that carry the key record. `undefined` when no key below Full autonomy did.
 *
 * @param stored - The row's `last_turn_limit`.
 */
export function keyLimitOf(stored: string | null): TurnPermissionCeiling | undefined {
  if (stored === null) return undefined;
  const limit = limitToCarryOn(stored).permissionCeiling;
  if (limit === undefined || !ceilingIsByKey(limit)) return undefined;
  return ceilingBounds(limit)
    .filter((bound) => bound !== 'runtime-default' && bound.byKey === true)
    .reduce<TurnPermissionCeiling | undefined>(joinCeilings, undefined);
}

/** A ceiling as a row keeps it, or `null` for none. */
function storedOrNone(ceiling: TurnPermissionCeiling | undefined): string | null {
  return ceiling === undefined ? null : JSON.stringify(ceiling);
}

/** A held row's limit with the keys' own beside it; one not known is the runtime's default. */
function withKeyLimitKept(
  limit: string | null,
  byKey: TurnPermissionCeiling | undefined
): string | null {
  if (byKey === undefined) return limit;
  const unknown = JSON.stringify(joinCeilings('runtime-default', byKey));
  if (limit === null) return unknown;
  if (limit === NO_LIMIT) return JSON.stringify(byKey);
  try {
    const parsed = TurnPermissionCeilingSchema.safeParse(JSON.parse(limit));
    return parsed.success ? JSON.stringify(joinCeilings(parsed.data, byKey)) : unknown;
  } catch {
    return unknown;
  }
}

/** What a turn DorkOS starts on its own to carry a chat on starts with, as the spread it takes. */
export interface CarryOnBound {
  permissionCeiling?: TurnPermissionCeiling;
  /** The ceiling is a continuation's hold; see `MessageOpts.continuationHold`. */
  continuationHold?: true;
  /** The mark of the turn it carries on; see `MessageOpts.carriedMarks`. */
  carriedMarks?: { outsider: true };
  /** Always set by `ceilingForCarryOn`, so the turn's start reads the bound again. */
  continues?: true;
}

/**
 * Two bounds as one that is never looser than either: every limit of both, each said once, and
 * the mark when either has it. The hold stays a continuation's (`continuationHold`) only while
 * every side that holds to the runtime's default is one.
 *
 * @param a - One bound.
 * @param b - The other.
 */
export function bothHold(a: CarryOnBound, b: CarryOnBound): CarryOnBound {
  const permissionCeiling = joinCeilings(a.permissionCeiling, b.permissionCeiling);
  const holds = [a, b].filter(
    (side) =>
      side.permissionCeiling !== undefined && ceilingHoldsForOutsider(side.permissionCeiling)
  );
  const continuation = holds.length > 0 && holds.every((side) => side.continuationHold === true);
  return {
    ...(permissionCeiling !== undefined ? { permissionCeiling } : {}),
    ...(continuation ? { continuationHold: true as const } : {}),
    ...(a.carriedMarks?.outsider === true || b.carriedMarks?.outsider === true
      ? { carriedMarks: { outsider: true as const } }
      : {}),
  };
}

/**
 * Every bound of both ceilings, each said once; `undefined` when neither has one.
 *
 * @param a - One ceiling.
 * @param b - The other.
 */
export function joinCeilings(
  a: TurnPermissionCeiling | undefined,
  b: TurnPermissionCeiling | undefined
): TurnPermissionCeiling | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  const bounds = [...ceilingBounds(a), ...ceilingBounds(b)];
  // A turn's own limit already holds the teammate it ran under: said once, so carrying a chat on
  // again and again never grows the list.
  const distinct = [...new Map(bounds.map((bound) => [JSON.stringify(bound), bound])).values()];
  return distinct.length === 1 ? distinct[0]! : distinct;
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
