/**
 * Every place a chat ever took outside words from, saved with the chat (`session_ever_outside`),
 * for the one question that is about the whole chat rather than its running turn
 * (`../chat-outside-words.ts`, `wholeChatIsClean`). The ever-read set in memory answers for this
 * process; this answers for the ones before it.
 *
 * Only that question reads it. What a chat sends on, and what holds its running turn, keep the
 * records they have. A chat with no row has nothing recorded.
 *
 * A row is kept under every id the chat answers to, and copied when it gains one. It is also
 * copied when one chat's words reach another: a fork, a move, a message, a read of the chat, a
 * chat it starts, a room post, a heartbeat's message, a schedule or a to-do (`work-words.ts`). Fails closed: a row that
 * cannot be read may name anything.
 *
 * @module services/core/turn-power/mark-record/ever-outside
 */
import { eq, sessionEverOutside, sessionMetadata, type Db } from '@dorkos/db';
import { env } from '../../../../env.js';
import { logger } from '../../../../lib/logger.js';
import { bridgedSenderVouched, chatContinuesOutsideWords, chatKeys } from '../continuation-hold.js';
import {
  EVER_SOURCES_MAX,
  UNKNOWN_READ_SOURCE,
  savedSourceOf,
  sourceIdentity,
  type ReadMarkSource,
} from './mark-source.js';

/** Launch origins whose every turn is a stranger's: an outside agent, a connected app's event. */
export const OUTSIDE_LAUNCH_ORIGINS: ReadonlySet<string> = new Set([
  'outside-sender',
  'connector-event',
]);

/** A bridged Telegram or Slack chat: a stranger's unless its turns say it is the owner's. */
export const BRIDGED_LAUNCH_ORIGIN = 'relay-binding';

/** How many ids are remembered; forgetting one only costs a read. */
const MEMORY = 10_000;

let db: Db | undefined;

/** Id → the sources its row holds, as this process last wrote or read it. Empty: no row. */
const rows = new Map<string, readonly ReadMarkSource[]>();

/** Ids whose last save failed, kept whole here until a save lands. */
const unsaved = new Map<string, readonly ReadMarkSource[]>();

/**
 * Hand over (or clear) the database the record is saved in. Forgets what this process remembered,
 * as a restart does.
 *
 * @param handle - The consolidated database; `undefined` clears it.
 */
export function setEverOutsideDb(handle: Db | undefined): void {
  db = handle;
  rows.clear();
  unsaved.clear();
}

/**
 * Remember an id's row, newest last, dropping the oldest past {@link MEMORY}. Inside a transaction
 * nothing is remembered: it may roll back, so the next read asks the table.
 */
function remember(id: string, sources: readonly ReadMarkSource[]): void {
  rows.delete(id);
  if (db?.$client.inTransaction) return;
  rows.set(id, sources);
  while (rows.size > MEMORY) rows.delete(rows.keys().next().value!);
}

function warn(message: string, sessionId: string, err: unknown): void {
  logger.warn(`[ever-outside] ${message}`, {
    sessionId,
    err: err instanceof Error ? err.message : String(err),
  });
}

/** The sources a saved list names; throws on anything that is not a list of them. */
function parse(text: string): readonly ReadMarkSource[] {
  const list: unknown = JSON.parse(text);
  const named = (item: unknown) =>
    typeof item === 'object' && item !== null && typeof (item as ReadMarkSource).kind === 'string';
  if (!Array.isArray(list) || list.length === 0 || !list.every(named)) {
    throw new Error('the saved sources are not a list of sources');
  }
  return list as ReadMarkSource[];
}

/** One id's saved sources; empty with no row or no database, `'unreadable'` when it can't be read. */
function rowOf(id: string): readonly ReadMarkSource[] | 'unreadable' {
  const known = unsaved.get(id) ?? rows.get(id);
  if (known !== undefined) return known;
  if (!db) return [];
  try {
    const row = db
      .select({ sources: sessionEverOutside.sources })
      .from(sessionEverOutside)
      .where(eq(sessionEverOutside.sessionId, id))
      .get();
    const sources = row === undefined ? [] : parse(row.sources);
    remember(id, sources);
    return sources;
  } catch (err) {
    warn('could not read where a chat took outside words from; counting it as unknown', id, err);
    return 'unreadable';
  }
}

/** Two lists as one: each source once, the oldest kept and an unknown one added past the bound. */
function merged(
  held: readonly ReadMarkSource[],
  added: readonly ReadMarkSource[]
): readonly ReadMarkSource[] {
  const seen = new Set(held.map(sourceIdentity));
  const fresh: ReadMarkSource[] = [];
  for (const source of added) {
    const key = sourceIdentity(source);
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push(savedSourceOf(source));
  }
  if (fresh.length === 0) return held;
  const all = [...held, ...fresh];
  if (all.length <= EVER_SOURCES_MAX) return all;
  // Already full, and it says so: nothing new to write.
  if (held.length > EVER_SOURCES_MAX) return held;
  return [...all.slice(0, EVER_SOURCES_MAX), UNKNOWN_READ_SOURCE];
}

/** Add sources to one id's row. A row that cannot be read is replaced by one that never passes. */
function add(id: string, added: readonly ReadMarkSource[]): void {
  if (!db) return;
  const held = rowOf(id);
  const next = merged(held === 'unreadable' ? [UNKNOWN_READ_SOURCE] : held, added);
  if (next === held && !unsaved.has(id)) return;
  const values = { sources: JSON.stringify(next), notedAt: new Date().toISOString() };
  try {
    db.insert(sessionEverOutside)
      .values({ sessionId: id, ...values })
      .onConflictDoUpdate({ target: sessionEverOutside.sessionId, set: values })
      .run();
    unsaved.delete(id);
    remember(id, next);
  } catch (err) {
    // Kept whole in memory, and tried again with the chat's next source.
    unsaved.set(id, next);
    warn('could not save where a chat took outside words from', id, err);
  }
}

/**
 * Keep a source a chat took outside words from, under every id it answers to.
 *
 * @param chat - The chat, by any id.
 * @param source - Where the words came from.
 */
export function keepEverOutside(chat: string, source: ReadMarkSource): void {
  for (const id of chatKeys(chat)) add(id, [source]);
}

/**
 * Add sources to a chat's record, under every id it answers to. A record only: it marks and holds
 * no turn.
 *
 * @param chat - The chat, by any id.
 * @param sources - What another chat's record passed on ({@link recordToPassOn}).
 */
export function addEverOutside(chat: string, sources: readonly ReadMarkSource[]): void {
  if (sources.length === 0) return;
  for (const id of chatKeys(chat)) add(id, sources);
}

/** {@link everOutsideOf}, with an unknown source for a record that cannot be read. */
function recordOf(chat: string): readonly ReadMarkSource[] {
  const held = everOutsideOf(chat);
  return held === 'unreadable' ? [UNKNOWN_READ_SOURCE] : held;
}

/**
 * Copy a chat's record to an id it gained: nothing when it has none, an unknown source when it
 * cannot be read.
 *
 * @param from - The id it went by.
 * @param to - The id it goes by now.
 */
export function renameEverOutside(from: string, to: string): void {
  if (from !== to) addEverOutside(to, recordOf(from));
}

/**
 * Whether the chat's stored row says a stranger's words are in it: an outside sender's or a
 * connected app's chat, a bridged one not known to hold only a vouched sender's, or one that
 * continues a chat that held them (`chatContinuesOutsideWords`).
 */
function startedOutside(chat: string): boolean {
  const handle = db;
  if (!handle) return false;
  if (chatContinuesOutsideWords(chat) !== false) return true;
  try {
    const origins = chatKeys(chat).map(
      (key) =>
        handle
          .select({ origin: sessionMetadata.launchOrigin })
          .from(sessionMetadata)
          .where(eq(sessionMetadata.sessionId, key))
          .get()?.origin ?? ''
    );
    if (origins.some((origin) => OUTSIDE_LAUNCH_ORIGINS.has(origin))) return true;
    if (!origins.includes(BRIDGED_LAUNCH_ORIGIN)) return false;
    return !env.DORKOS_MARK_STRANGER_TURNS || !bridgedSenderVouched(chat);
  } catch (err) {
    warn('could not read how a chat was started; counting it as unknown', chat, err);
    return true;
  }
}

/**
 * What a chat's record passes on with its words: every source it holds, and an unknown one when it
 * cannot be read, the chat's stored row says a stranger's words are in it, or no chat is known.
 *
 * @param chat - The chat whose words are passed on, by any id; none when nobody knows it.
 */
export function recordToPassOn(chat: string | null | undefined): readonly ReadMarkSource[] {
  if (!chat) return [UNKNOWN_READ_SOURCE];
  return startedOutside(chat) ? merged(recordOf(chat), [UNKNOWN_READ_SOURCE]) : recordOf(chat);
}

/**
 * Copy a chat's record to another chat its words reached ({@link recordToPassOn}). A record only:
 * it marks and holds no turn.
 *
 * @param from - The chat the words came from; none when nobody knows it.
 * @param to - The chat they reached.
 */
export function carryEverOutside(from: string | undefined, to: string): void {
  if (from !== to) addEverOutside(to, recordToPassOn(from));
}

/**
 * Every source a chat ever took outside words from, by its saved record: empty when none was
 * recorded, `'unreadable'` when a row it needs cannot be read.
 *
 * @param chat - The chat, by any id.
 */
export function everOutsideOf(chat: string): readonly ReadMarkSource[] | 'unreadable' {
  let all: readonly ReadMarkSource[] = [];
  for (const id of chatKeys(chat)) {
    const row = rowOf(id);
    if (row === 'unreadable') return row;
    all = merged(all, row);
  }
  return all;
}
