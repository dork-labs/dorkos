/**
 * The durable record of how an agent-launched chat started (spec `fewer-asks` item 12): the
 * `session_metadata.spin_off_start` column, written once at launch and read by the cleared-chat
 * checks (`core/turn-power/chat-outside-words.ts`, `clearedReadOwed`) through the port startup
 * sets.
 *
 * Execution state about a chat, kept on the computer that runs it beside `launch_origin` (the
 * one-space-model rule in `AGENTS.md`): it decides how this computer's runtimes mark that chat's
 * file reads, and like the runtime's own transcript it means nothing away from that computer.
 *
 * - **First write wins.** A value is never overwritten, so `cleared`, written before a person's
 *   yes is spent, stays even if the launch then starts marked: that only adds checks.
 * - **Fails closed.** An agent's launch with no value, a chat with no row under any id it answers
 *   to, or a row that cannot be read is one a person may have cleared.
 *
 * @module services/core/runtime-seam/spin-off-start
 */
import { eq, inArray, sessionMetadata, sql, type Db } from '@dorkos/db';

/** How an agent-launched chat started, as its row records it. */
export type SpinOffStart = NonNullable<typeof sessionMetadata.$inferSelect.spinOffStart>;

/**
 * Write how a chat started, once: an empty column is filled, a written one kept. The row is made
 * when the chat has none yet, as the pre-launch settings write would. Throws when it cannot write.
 *
 * @param db - The computer's database.
 * @param sessionId - The chat, by the id its launch minted.
 * @param value - How it started.
 * @returns Whether the row now holds `value`.
 */
export function writeSpinOffStart(db: Db, sessionId: string, value: SpinOffStart): boolean {
  const row = db
    .insert(sessionMetadata)
    .values({ sessionId, spinOffStart: value, createdAt: new Date().toISOString() })
    .onConflictDoUpdate({
      target: sessionMetadata.sessionId,
      set: { spinOffStart: sql`coalesce(${sessionMetadata.spinOffStart}, ${value})` },
    })
    .returning({ spinOffStart: sessionMetadata.spinOffStart })
    .get();
  return row?.spinOffStart === value;
}

/**
 * Write that a chat a person cleared now goes by a new id, when a row is already there under it
 * and holds no value: the row a rekey moves carries its own. Throws when it cannot write.
 *
 * @param db - The computer's database.
 * @param to - The id it goes by now.
 */
export function writeSpinOffStartRenamed(db: Db, to: string): void {
  db.update(sessionMetadata)
    .set({ spinOffStart: sql`coalesce(${sessionMetadata.spinOffStart}, 'cleared')` })
    .where(eq(sessionMetadata.sessionId, to))
    .run();
}

/**
 * Whether a chat started cleared of its launcher's mark, read from its rows under every id it
 * answers to: `true` when one says `cleared`, `false` when one says it started any other way or
 * names an origin that is not an agent's launch, and `'unreadable'` otherwise (no row, or an
 * agent's launch with no value): not known clean. Throws when it cannot read.
 *
 * @param db - The computer's database.
 * @param ids - Every id the chat answers to.
 */
export function spinOffStartVerdict(db: Db, ids: readonly string[]): boolean | 'unreadable' {
  const rows = db
    .select({ start: sessionMetadata.spinOffStart, origin: sessionMetadata.launchOrigin })
    .from(sessionMetadata)
    .where(inArray(sessionMetadata.sessionId, [...ids]))
    .all();
  if (rows.some((row) => row.start === 'cleared')) return true;
  if (rows.some((row) => row.start !== null)) return false;
  // No value: an agent's launch may be one a person cleared; a row of any other origin (or one
  // written before the origin was, which no launch leaves without a value) never was.
  const unknown = rows.length === 0 || rows.some((row) => row.origin === 'agent-launch');
  return unknown ? 'unreadable' : false;
}

/**
 * What a merged row keeps when a rename joins two rows: `cleared` when either was, else the
 * destination's value, else the source's, as `launch_origin` is kept.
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

/**
 * The record the cleared-chat checks read and launches write (`setClearedStartRecord`), over this
 * computer's database.
 *
 * @param db - The computer's database.
 */
export function spinOffStartRecord(db: Db) {
  return {
    cleared: (ids: readonly string[]) => spinOffStartVerdict(db, ids),
    started: (sessionId: string, value: SpinOffStart) => writeSpinOffStart(db, sessionId, value),
    renamed: (_from: string, to: string) => writeSpinOffStartRenamed(db, to),
  };
}
