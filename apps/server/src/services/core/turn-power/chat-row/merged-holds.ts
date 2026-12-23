/**
 * What a merged chat row keeps of what its turns left on it, when a rename joins two rows: the
 * holds (DOR-4593) and the latest turn's teammates (DOR-5752). Each merge keeps the stricter of
 * the two, so a rename never loosens a chat.
 *
 * @module services/core/turn-power/chat-row/merged-holds
 */
import type { TeammateOrigin } from '@dorkos/shared/agent-runtime';
import { mergeTeammateOrigins } from '@dorkos/shared/permission-semantics';

/**
 * What a merged chat row keeps of the holds (DOR-4593): held if either row was, and a stranger's
 * if either was, or if either is not known. Only two vouched rows stay vouched.
 *
 * @param a - One row's holds.
 * @param b - The other row's holds.
 */
export function mergedHolds(
  a: { lastTurnHeld: boolean | null; bridgedSender: 'vouched' | 'stranger' | null },
  b: { lastTurnHeld: boolean | null; bridgedSender: 'vouched' | 'stranger' | null }
): { lastTurnHeld: boolean | null; bridgedSender: 'vouched' | 'stranger' | null } {
  const held = a.lastTurnHeld === true || b.lastTurnHeld === true;
  return {
    lastTurnHeld: held ? true : (a.lastTurnHeld ?? b.lastTurnHeld),
    bridgedSender:
      a.bridgedSender === 'vouched' && b.bridgedSender === 'vouched'
        ? 'vouched'
        : a.bridgedSender === 'stranger' || b.bridgedSender === 'stranger'
          ? 'stranger'
          : null,
  };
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
