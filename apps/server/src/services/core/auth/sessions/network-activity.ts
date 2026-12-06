/**
 * When a network sign-in was last used, for its 12-hour idle limit (DOR-4744;
 * `./session-route.ts` reads it).
 *
 * The session gate stamps `session.last_active_at` each time a network sign-in
 * works, at most once per {@link NETWORK_ACTIVITY_WRITE_MS}, straight on the row.
 * The limit is counted on the server, so a device cannot keep its sign-in alive
 * by saying it was busy. Better Auth's own renewal is not used for this: it
 * writes at most once a day, which is far coarser than 12 hours.
 *
 * @module services/core/auth/sessions/network-activity
 */
import { and, eq, isNotNull, session } from '@dorkos/db';

import { readAuthDb } from '../index.js';

/** How often one sign-in's last use is written, at most: once a minute. */
export const NETWORK_ACTIVITY_WRITE_MS = 60_000;

/** The last write per session id, so a busy device writes once a minute. */
const lastWrite = new Map<string, number>();

/** Most sessions remembered before the oldest are forgotten. */
const MAX_REMEMBERED = 1000;

/**
 * Record that a network sign-in was just used.
 *
 * @param sessionId - The session's id.
 * @param now - The current time, for tests.
 */
export function noteNetworkSessionUsed(sessionId: string, now = Date.now()): void {
  const db = readAuthDb();
  if (!db) return;
  const last = lastWrite.get(sessionId);
  if (last !== undefined && now - last < NETWORK_ACTIVITY_WRITE_MS) return;
  lastWrite.delete(sessionId);
  lastWrite.set(sessionId, now);
  if (lastWrite.size > MAX_REMEMBERED) lastWrite.delete(lastWrite.keys().next().value!);
  db.update(session)
    .set({ lastActiveAt: new Date(now) })
    // Only a sign-in that was stamped when made; an unstamped one stays ended.
    .where(and(eq(session.id, sessionId), isNotNull(session.lastActiveAt)))
    .run();
}

/**
 * Forget the write times. Tests only.
 *
 * @internal
 */
export function resetNetworkActivityForTests(): void {
  lastWrite.clear();
}
