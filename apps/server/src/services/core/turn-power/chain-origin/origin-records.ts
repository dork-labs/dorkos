/**
 * The saved record of who started the chain each chat's latest turn belongs to, and of what is
 * known of everything the chat ran (`session_chain_origins`). Memory is a bounded cache of the
 * rows: an entry dropped from it is read back, never guessed.
 *
 * Fails closed: a record that cannot be read is `unknown` and unproven, and a write never clears
 * the note that a stranger's turn ran.
 *
 * @module services/core/turn-power/chain-origin/origin-records
 */
import {
  eq,
  sessionChainOrigins,
  sessionNativeBindings,
  sql,
  type Db,
  type SessionChainOriginRow,
} from '@dorkos/db';
import { strictestOrigin, type ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { logger } from '../../../../lib/logger.js';
import { chatKeys, chatRanBefore } from '../continuation-hold.js';

/** What is known of everything a chat ran; see `session_chain_origins.history`. */
export type ChatHistory = SessionChainOriginRow['history'];

/** One chat's record. */
export interface OriginRecord {
  /** Who started the chain its latest turn belongs to. */
  readonly origin: ChainOrigin;
  /** Whether a stranger's turn ever ran in it. */
  readonly strangerRan: boolean;
  /** What is known of everything it ran. */
  readonly history: ChatHistory;
  /**
   * Set when the origin is `unknown` only because of that history: everything the turn itself was
   * given was the team's. For the audit log alone, so kept in memory and never saved.
   */
  readonly forHistory?: true;
}

/** Whether everything a chat ran is on record, so its origin can be `team`. */
export function historyIsKnown(history: ChatHistory): boolean {
  return history === 'born' || history === 'inferred';
}

/** The answer for a record that cannot be read: nothing about the chat is known. */
const UNREADABLE: OriginRecord = { origin: 'unknown', strangerRan: false, history: 'unproven' };

/** Weakest first: two records of one chat keep the weaker claim. */
const HISTORY_ORDER: readonly ChatHistory[] = ['unproven', 'older', 'carried', 'inferred', 'born'];

/** How many rows are cached. */
const MEMORY = 10_000;

let db: Db | undefined;

/** Rows by session id, as last written or read. */
const cache = new Map<string, OriginRecord>();

/**
 * Records whose write failed, by session id: the saved row says something older, so these are never
 * dropped for it.
 */
const unsaved = new Map<string, OriginRecord>();

/**
 * Hand over (or clear) the database the records are saved in. Forgets what this process
 * remembered, as a restart does.
 *
 * @param handle - The consolidated database; `undefined` clears it.
 */
export function setChainOriginDb(handle: Db | undefined): void {
  db = handle;
  forgetCachedOrigins();
}

/** Forget what this process remembers, as a restart does; the saved rows stay. */
export function forgetCachedOrigins(): void {
  cache.clear();
  unsaved.clear();
}

function warn(message: string, sessionId: string, err: unknown): void {
  logger.warn(`[chain-origin] ${message}`, {
    sessionId,
    err: err instanceof Error ? err.message : String(err),
  });
}

function remember(id: string, record: OriginRecord): void {
  cache.delete(id);
  cache.set(id, record);
  if (cache.size > MEMORY) cache.delete(cache.keys().next().value!);
}

/** The record under one id. */
function rowOf(id: string): OriginRecord | undefined {
  const known = unsaved.get(id) ?? cache.get(id);
  if (known || !db) return known;
  try {
    const row = db
      .select()
      .from(sessionChainOrigins)
      .where(eq(sessionChainOrigins.sessionId, id))
      .get();
    if (!row) return undefined;
    const { origin, strangerRan, history } = row;
    const record = { origin, strangerRan, history };
    remember(id, record);
    return record;
  } catch (err) {
    warn('could not read who started a chain; nothing is known of it', id, err);
    return UNREADABLE;
  }
}

/** Two records of one chat as one: the strictest of each part. */
function mergeRecords(a: OriginRecord, b: OriginRecord): OriginRecord {
  return {
    origin: strictestOrigin([a.origin, b.origin]),
    strangerRan: a.strangerRan || b.strangerRan,
    history: HISTORY_ORDER[Math.min(...[a, b].map((r) => HISTORY_ORDER.indexOf(r.history)))]!,
    ...(a.forHistory && b.forHistory ? { forHistory: true } : {}),
  };
}

/**
 * A chat's record under every id it answers to here, or `undefined` when none has one.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function originRecordOf(sessionId: string): OriginRecord | undefined {
  const found = chatKeys(sessionId).flatMap((id) => rowOf(id) ?? []);
  return found.length === 0 ? undefined : found.reduce(mergeRecords);
}

/**
 * Save a chat's record under the given ids. The note that a stranger's turn ran is never cleared:
 * what is remembered is what the row holds after the save, so a note this process could not read
 * still counts. Never throws: a record that could not be saved is kept in memory until one is, and
 * never as the team's when nobody could say what the row held.
 */
function write(ids: readonly string[], record: OriginRecord): void {
  for (const id of ids) {
    const known = unsaved.get(id) ?? cache.get(id);
    const next = { ...record, strangerRan: record.strangerRan || known?.strangerRan === true };
    remember(id, next);
    if (!db) continue;
    const { origin, strangerRan, history } = next;
    const set = { origin, strangerRan, history, updatedAt: new Date().toISOString() };
    try {
      const saved = db
        .insert(sessionChainOrigins)
        .values({ sessionId: id, ...set })
        .onConflictDoUpdate({
          target: sessionChainOrigins.sessionId,
          set: {
            ...set,
            strangerRan: sql`max(${sessionChainOrigins.strangerRan}, ${next.strangerRan ? 1 : 0})`,
          },
        })
        .returning({ strangerRan: sessionChainOrigins.strangerRan })
        .get();
      if (saved.strangerRan) remember(id, { ...next, strangerRan: true });
      unsaved.delete(id);
    } catch (err) {
      const kept = known ? next.origin : strictestOrigin([next.origin, 'unknown']);
      unsaved.set(id, { ...next, origin: kept });
      warn('could not save who started a chain; keeping it in memory', id, err);
    }
  }
}

/**
 * Save a chat's record under every id it answers to here, so a restart that forgets a rename still
 * finds it.
 *
 * @param sessionId - The chat, by any id it answers to here.
 * @param record - What is true of it now.
 */
export function saveOriginRecord(sessionId: string, record: OriginRecord): void {
  write(chatKeys(sessionId), record);
}

/**
 * Whether this is a chat's very first turn, so its whole history is on record from here: DorkOS
 * recorded the chat in this process and no turn of it, and no runtime had it before (a chat begun
 * in a runtime's own app has words nobody here saw). Asked before the turn is recorded. `false`
 * with no database and when it cannot be read.
 *
 * @param sessionId - The chat.
 */
export function isFirstTurnOf(sessionId: string): boolean {
  const handle = db;
  if (!handle || chatRanBefore(sessionId)) return false;
  try {
    return chatKeys(sessionId).every(
      (id) =>
        handle
          .select({ id: sessionNativeBindings.sessionId })
          .from(sessionNativeBindings)
          .where(eq(sessionNativeBindings.sessionId, id))
          .get() === undefined
    );
  } catch (err) {
    warn('could not read whether a chat ran before; counting that it did', sessionId, err);
    return false;
  }
}

/**
 * Note that DorkOS just minted a chat, before anything ran in it, so a restart between its first
 * message and its first turn does not read as history nobody saw. A chat with a record is left
 * alone.
 *
 * @param sessionId - The id DorkOS minted for it.
 */
export function noteChatMinted(sessionId: string): void {
  if (originRecordOf(sessionId) !== undefined) return;
  saveOriginRecord(sessionId, { origin: 'unknown', strangerRan: false, history: 'born' });
}

/**
 * Carry a chat's record to the id it goes by next: the strictest of both when that id has one.
 *
 * @param from - The id the chat was recorded under.
 * @param to - The id it is known by now.
 */
export function aliasOriginRecord(from: string, to: string): void {
  if (from === to) return;
  const source = originRecordOf(from);
  if (source === undefined) return;
  const target = rowOf(to);
  write([to], target === undefined ? source : mergeRecords(target, source));
}

/**
 * Carry a chat's record onto a DIFFERENT chat that starts from what it said (a moved seat, a
 * continued chat, a fork): the strictest of both. A chat with no record hands on that nothing is
 * known of it. A chat with none of its own yet still has to be seen at its first turn before it
 * counts as accounted for.
 *
 * @param from - The chat whose words go on.
 * @param to - The chat that starts from them.
 */
export function carryOriginRecord(from: string, to: string): void {
  if (from === to) return;
  const source = originRecordOf(from) ?? UNREADABLE;
  const target = originRecordOf(to);
  const known = historyIsKnown(source.history) || source.history === 'carried';
  saveOriginRecord(
    to,
    target === undefined
      ? { ...source, history: known ? 'carried' : 'unproven' }
      : mergeRecords(target, source)
  );
}
