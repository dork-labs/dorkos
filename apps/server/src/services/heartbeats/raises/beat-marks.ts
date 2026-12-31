/**
 * Whether a beat's turn read words DorkOS can't vouch for, kept on its row (spec `fewer-asks`
 * §8.2.1), so what it raised keeps the mark: a held room post or note is judged again when it
 * sends, and a later beat that reads its raises or report lines starts marked. A beat from before
 * this was kept has no record (NULL), which counts as unknown, never as clean.
 *
 * @module services/heartbeats/raises/beat-marks
 */
import type { TurnPermissionBound, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { inArray, eq } from 'drizzle-orm';
import { heartbeatBeats, type Db } from '@dorkos/db';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import { carryEverOutside } from '../../core/turn-power/chat-outside-words.js';

/** What a set of beats' turns read; unknown is never clean. */
export type BeatsMark = 'clean' | 'marked' | 'unknown';

/**
 * Record that a beat's turn read outside words.
 *
 * @param db - The database.
 * @param id - The beat's id.
 */
export function markBeat(db: Db, id: string): void {
  db.update(heartbeatBeats).set({ marked: 1 }).where(eq(heartbeatBeats.id, id)).run();
}

/**
 * What these beats' turns read, together: `marked` when any was, else `unknown` when any has no
 * record of it (from before it was kept, or no longer on record), else `clean`.
 *
 * @param db - The database.
 * @param ids - Beat ids; duplicates are fine.
 */
export function beatsMark(db: Db, ids: readonly string[]): BeatsMark {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return 'clean';
  const rows = db
    .select({ marked: heartbeatBeats.marked })
    .from(heartbeatBeats)
    .where(inArray(heartbeatBeats.id, wanted))
    .all();
  if (rows.some((row) => row.marked === 1)) return 'marked';
  return rows.length < wanted.length || rows.some((row) => row.marked === null)
    ? 'unknown'
    : 'clean';
}

/** The chats some beats' words were written in; `undefined` for a beat no longer on record. */
export type BeatChats = readonly (string | undefined)[];

/**
 * The chats these beats' turns ran in, for the records of whoever reads their words. A beat that
 * ran no turn answers to a key of its own, which holds what earlier beats' lines it passed on brought.
 *
 * @param db - The database.
 * @param ids - Beat ids; duplicates are fine.
 */
export function beatChats(db: Db, ids: readonly string[]): BeatChats {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return [];
  const rows = db
    .select({ id: heartbeatBeats.id, chat: heartbeatBeats.turnSessionId })
    .from(heartbeatBeats)
    .where(inArray(heartbeatBeats.id, wanted))
    .all();
  const chats = new Set(rows.map((row) => row.chat ?? `work:beat:${row.id}`));
  return rows.length < wanted.length ? [...chats, undefined] : [...chats];
}

/**
 * Copy where these beats' words came from to the record of a chat they reach. It marks nothing.
 *
 * @param db - The database.
 * @param ids - Beat ids.
 * @param chat - The chat that is shown them, or sends them on.
 */
export function passBeatWords(db: Db, ids: readonly string[], chat: string): void {
  for (const from of beatChats(db, ids)) carryEverOutside(from, chat);
}

/**
 * {@link passBeatWords} to the beat that sends earlier beats' lines on, whether it ran a turn or not.
 *
 * @param db - The database.
 * @param ids - The earlier beats.
 * @param beatId - The beat sending them.
 */
export function passBeatWordsOn(db: Db, ids: readonly string[], beatId: string): void {
  const [sender] = beatChats(db, [beatId]);
  if (sender) passBeatWords(db, ids, sender);
}

/**
 * Why a beat that read earlier beats starts marked, for the mark record: an unknown source, named
 * apart when the earlier beat has no record of its mark (QA counts that cost on its own).
 *
 * @param mark - What the earlier beats' turns read.
 */
export function startSourcesFor(mark: BeatsMark): ReadMarkSource[] {
  if (mark === 'clean') return [];
  return mark === 'unknown'
    ? [{ kind: 'unknown', reason: 'pre-upgrade-beat-record' }]
    : [{ kind: 'unknown' }];
}

/**
 * Every bound of two ceilings together, so each still holds. Undefined when neither has any.
 *
 * @param a - One ceiling.
 * @param b - The other.
 */
export function combineCeilings(
  a: TurnPermissionCeiling | undefined,
  b: TurnPermissionCeiling | undefined
): TurnPermissionCeiling | undefined {
  const all = [a, b].flatMap((c): TurnPermissionBound[] =>
    c === undefined
      ? []
      : Array.isArray(c)
        ? [...(c as TurnPermissionBound[])]
        : [c as TurnPermissionBound]
  );
  return all.length === 0 ? undefined : all.length === 1 ? all[0] : all;
}
