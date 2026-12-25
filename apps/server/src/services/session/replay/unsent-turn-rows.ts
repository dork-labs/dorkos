/**
 * The recorded turns whose words never reached the agent (DOR-5295): the row
 * that says so, and the `turn_start` it closed, which holds the words.
 *
 * @module services/session/replay/unsent-turn-rows
 */
import { and, desc, eq, lt, or, sessionEvents, sql, type Db } from '@dorkos/db';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import { parsePayload } from './session-event-row.js';

/**
 * Read a session's unsent turns as `turn_start`, ending, `turn_start`, ending.
 *
 * Runs on every history read, so SQLite finds the endings; nearly every session
 * has none and stops there.
 *
 * @param db - The database holding `session_events`.
 * @param sessionId - DorkOS session identifier.
 */
export function readUnsentTurnRows(db: Db, sessionId: string): SessionEvent[] {
  const ofSession = eq(sessionEvents.sessionId, sessionId);
  const endings = db
    .select()
    .from(sessionEvents)
    .where(
      and(
        ofSession,
        or(
          sql`${sessionEvents.payload} LIKE '%"terminalReason":"stopped_before_start"%'`,
          sql`${sessionEvents.payload} LIKE '%"reason":"start-not-recorded"%'`
        )
      )
    )
    .orderBy(sessionEvents.seq)
    .all();
  return endings.flatMap((ending) => {
    const start = db
      .select()
      .from(sessionEvents)
      .where(
        and(
          ofSession,
          lt(sessionEvents.seq, ending.seq),
          sql`${sessionEvents.payload} LIKE '%"type":"turn_start"%'`
        )
      )
      .orderBy(desc(sessionEvents.seq))
      .limit(1)
      .get();
    const rows = start ? [parsePayload(start), parsePayload(ending)] : [];
    return rows.filter((event) => event !== null);
  });
}
