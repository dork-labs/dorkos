/**
 * Whether a failed room turn failed because its account ran out of usage
 * (DOR-2823), so the room can say when the agent can answer again instead of
 * "ran into a problem".
 *
 * @module server/services/rooms/notices/usage-limit
 */
import { testWorldLimitOf } from '../reseat/test-account-world.js';

/** A usage limit as the session limit store keeps it. */
export interface StoredUsageLimit {
  /** When it resets (ISO 8601), or `null` when unknown. */
  resetsAt: string | null;
}

/**
 * The usage limit a chat is under right now, if any.
 *
 * @param lookup - Reads the limit a chat's account hit during its last turn.
 *   Absent in a harness without the limit store.
 * @param sessionId - The chat as it is bound now: a first turn may have
 *   renamed it, and the limit is filed under the new name.
 * @param now - The current time, in ms.
 * @returns The limit, or `null` for none or for one whose reset is already
 *   past (a stale row, not why this turn failed).
 */
export function usageLimitNow(
  lookup: ((sessionId: string) => StoredUsageLimit | null) | undefined,
  sessionId: string,
  now = Date.now()
): StoredUsageLimit | null {
  const stored = lookup?.(sessionId) ?? null;
  if (stored === null) return null;
  return stored.resetsAt === null || Date.parse(stored.resetsAt) > now ? stored : null;
}

/** Reads a chat's stored usage limit on the computer that ran it; startup registers it. */
let storedLimitReader: ((sessionId: string) => StoredUsageLimit | null) | undefined;

/**
 * Register (or clear) how a chat's stored usage limit is read: the computer
 * side's limit store, which startup reads (the rooms domain imports no turn code).
 *
 * @param reader - The reader, or `undefined`.
 */
export function setStoredUsageLimitReader(
  reader: ((sessionId: string) => StoredUsageLimit | null) | undefined
): void {
  storedLimitReader = reader;
}

/**
 * The usage limit a chat's account hit during its last turn, read at the
 * moment of failure, never cached.
 *
 * @param sessionId - The chat.
 * @returns When it resets, or `null` when the chat is under no limit.
 */
export function storedUsageLimit(sessionId: string): StoredUsageLimit | null {
  // The forced-limit seam (DOR-3143): `null` unless a test set a world, which
  // only the test runtime can.
  const forced = testWorldLimitOf(sessionId);
  if (forced !== null) return forced;
  return storedLimitReader?.(sessionId) ?? null;
}
