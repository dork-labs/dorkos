/**
 * Chats whose read record holds outside text the "Outside text" switch let through at Record only
 * or Off (spec `fewer-asks` §7.1). Nothing here holds the turn itself. It says the turn is not
 * clean, for the checks the switch never lifts (D9, `outsider-turn.ts`) and for what must never
 * trust such a turn (an agent it creates is not owner-made, §7.3; a memory note it writes is
 * stamped); and, at Record only, that what the turn sends on carries the words.
 *
 * Saved with the chat (`session_switch_reads`), so a restart cannot make such a chat read as
 * clean: the read made no mark and set no hold, so nothing else on the chat's row remembers it.
 * Memory keeps every entry until the read record ends ({@link endSwitchReads}), never dropping one
 * early: a dropped entry would read as clean. A saved row this process has not read is read once
 * per chat; this module is the table's only writer, so what it remembers stays true. A record that
 * cannot be read may hold one, so it does.
 *
 * @module services/core/turn-power/mark-record/switch-reads
 */
import path from 'node:path';
import { and, eq, isNull, ne, or, sessionSwitchReads, type Db } from '@dorkos/db';
import type { OutsideTextStop } from '@dorkos/shared/permissions';
import { logger } from '../../../../lib/logger.js';
import { chatMarkRose } from '../running-turn-marks.js';

/** A stop that lets a read through. */
type LettingStop = Exclude<OutsideTextStop, 'ask'>;

/** One chat's entry: the strictest stop that let a read through, and the agent it counts for. */
interface SwitchRead {
  readonly stop: LettingStop;
  /** The agent's home key; `null` when none resolved, which counts for every agent. */
  readonly agent: string | null;
}

let db: Db | undefined;

/** Chats (by first id) with an entry, noted here or read back from the table. */
const reads = new Map<string, SwitchRead>();

/** Chats (by first id) this process knows have no saved row. */
const noRow = new Set<string>();

/** How many chats {@link noRow} remembers; forgetting one only costs a read. */
const NO_ROW_MAX = 10_000;

/**
 * Hand over (or clear) the database entries are saved in. Forgets what this process remembered,
 * as a restart does.
 *
 * @param handle - The consolidated database; `undefined` clears it.
 */
export function setSwitchReadsDb(handle: Db | undefined): void {
  db = handle;
  reads.clear();
  noRow.clear();
}

/** The agent's home as both sides hand it: from its verified identity, so already its home. */
function agentKey(agentPath: string | undefined): string | null {
  return agentPath === undefined ? null : path.resolve(agentPath);
}

function warn(message: string, sessionId: string, err: unknown): void {
  logger.warn(`[switch-reads] ${message}`, {
    sessionId,
    err: err instanceof Error ? err.message : String(err),
  });
}

/**
 * Note that the switch let a read through in a chat's current turn. Record only outranks Off: it
 * still carries.
 *
 * @param sessionId - The chat, by its first id.
 * @param agentPath - The agent's home, from its verified identity.
 * @param letThrough - The stop that let it through.
 */
export function noteSwitchRead(
  sessionId: string,
  agentPath: string | undefined,
  letThrough: LettingStop
): void {
  // The saved row too, so an Off read after a restart can't overwrite a Record only one. A row
  // that can't be read may be Record only, so the stricter stop is noted.
  const saved = entryOf(sessionId);
  const stop: LettingStop = saved === 'unreadable' ? 'record-only' : letThrough;
  const had = typeof saved === 'object' ? saved : undefined;
  if (had && (had.stop === 'record-only' || had.stop === stop)) {
    // Nothing new to keep, but it may have landed after the turn that left the entry.
    chatMarkRose(sessionId, { letThrough: true });
    return;
  }
  const entry: SwitchRead = { stop, agent: had?.agent ?? agentKey(agentPath) };
  reads.set(sessionId, entry);
  noRow.delete(sessionId);
  saveEntry(sessionId, entry);
  chatMarkRose(sessionId, { letThrough: true });
}

/**
 * Give an id a chat gained the entry the chat has, the stricter of the two when it has its own. A
 * record that cannot be read counts as one Record only let through.
 *
 * @param from - The chat, by its first id.
 * @param to - The id it gained, by its first id.
 */
export function carrySwitchRead(from: string, to: string): void {
  const entry = from === to ? undefined : entryOf(from);
  if (entry === undefined) return;
  if (entry === 'unreadable') noteSwitchRead(to, undefined, 'record-only');
  else noteSwitchRead(to, entry.agent ?? undefined, entry.stop);
}

/** Save a chat's entry. A failed save is kept in memory. */
function saveEntry(sessionId: string, entry: SwitchRead): void {
  if (!db) return;
  const { stop } = entry;
  try {
    db.insert(sessionSwitchReads)
      .values({
        sessionId,
        agentPath: entry.agent,
        stop,
        notedAt: new Date().toISOString(),
      })
      .onConflictDoUpdate({ target: sessionSwitchReads.sessionId, set: { stop } })
      .run();
  } catch (err) {
    // Memory still holds it, so this process stays strict; a restart may not.
    warn('could not save a read the switch let through', sessionId, err);
  }
}

/** A chat's entry, from memory or its saved row; `'unreadable'` when the row cannot be read. */
function entryOf(sessionId: string): SwitchRead | undefined | 'unreadable' {
  const known = reads.get(sessionId);
  if (known || !db || noRow.has(sessionId)) return known;
  try {
    const row = db
      .select({ stop: sessionSwitchReads.stop, agent: sessionSwitchReads.agentPath })
      .from(sessionSwitchReads)
      .where(eq(sessionSwitchReads.sessionId, sessionId))
      .get();
    if (!row) {
      noRow.add(sessionId);
      if (noRow.size > NO_ROW_MAX) noRow.delete(noRow.values().next().value!);
      return undefined;
    }
    const entry: SwitchRead = { stop: row.stop, agent: row.agent };
    reads.set(sessionId, entry);
    return entry;
  } catch (err) {
    warn('could not read whether the switch let a read through; counting one', sessionId, err);
    return 'unreadable';
  }
}

/**
 * Whether the switch let a read through in this chat's current read record, or in any of the
 * agent's chats, named or not (a row no agent was resolved for counts for every agent). Agent-wide
 * on purpose: a hand-off's seat turn carries nothing from a read let through at Don’t ask, so the
 * seat's own post is held only because its agent's drafting chat read it. `'unreadable'` when the
 * record that decides it cannot be read: a turn's rules object is never built on one (C2).
 *
 * @param sessionId - The chat, by its first id, when known.
 * @param agentPath - The agent's home, from its verified identity.
 */
export function readSwitchLetThrough(
  sessionId: string | undefined,
  agentPath: string | undefined
): boolean | 'unreadable' {
  const entry = sessionId === undefined ? undefined : entryOf(sessionId);
  if (entry !== undefined) return entry === 'unreadable' ? entry : true;
  return agentPath === undefined ? false : agentHasSwitchRead(path.resolve(agentPath));
}

/**
 * Whether the switch let a read through in another chat of this agent, by a row that names the
 * agent: for the line on a card (spec `fewer-asks` §8.4), never for a gate. `false` when this
 * chat holds one itself, when only a row naming no agent counts, and when the record cannot be
 * read: none of those says it was another chat of this agent.
 *
 * @param sessionId - The chat raising the card, by its first id.
 * @param agentPath - The agent's home, from its verified identity.
 */
export function otherChatLetReadThrough(sessionId: string, agentPath: string): boolean {
  if (entryOf(sessionId) !== undefined) return false;
  const key = path.resolve(agentPath);
  for (const entry of reads.values()) if (entry.agent === key) return true;
  if (!db) return false;
  try {
    const row = db
      .select({ id: sessionSwitchReads.sessionId })
      .from(sessionSwitchReads)
      .where(eq(sessionSwitchReads.agentPath, key))
      .get();
    return row !== undefined;
  } catch (err) {
    warn('could not read which chat of an agent has a read the switch let through', key, err);
    return false;
  }
}

/** Whether any of the agent's chats holds one, leaving out the chat named in `except`. */
function agentHasSwitchRead(key: string, except?: string): boolean | 'unreadable' {
  for (const [chat, entry] of reads) {
    if (chat !== except && (entry.agent === key || entry.agent === null)) return true;
  }
  if (!db) return false;
  try {
    const row = db
      .select({ id: sessionSwitchReads.sessionId })
      .from(sessionSwitchReads)
      .where(
        and(
          or(eq(sessionSwitchReads.agentPath, key), isNull(sessionSwitchReads.agentPath)),
          except === undefined ? undefined : ne(sessionSwitchReads.sessionId, except)
        )
      )
      .get();
    return row !== undefined;
  } catch (err) {
    warn('could not read whether an agent has a read the switch let through', key, err);
    return 'unreadable';
  }
}

/** Where the reads the switch let through that hold one agent's turn were made. */
interface SwitchReadPlaces {
  /** The chat's own read record holds one, or could not be read. */
  readonly own: boolean;
  /**
   * One is held by something the chat's own sources can't speak for: another of the agent's
   * chats, a row no agent was resolved for, or a record that can't be read.
   */
  readonly elsewhere: boolean;
}

/**
 * Where the reads that make {@link readSwitchLetThrough} say yes were made. A saved row names no
 * source, so only a read in the chat itself can be judged by what that chat read.
 *
 * @param sessionId - The chat, by its first id.
 * @param agentPath - The agent's home, from its verified identity; absent, the chat's own read can't
 *   be placed, and no other chat's is known, as {@link readSwitchLetThrough} answers.
 */
export function switchReadPlaces(
  sessionId: string,
  agentPath: string | undefined
): SwitchReadPlaces {
  const entry = entryOf(sessionId);
  const own = entry !== undefined;
  if (agentPath === undefined || entry === 'unreadable') return { own, elsewhere: own };
  const key = path.resolve(agentPath);
  if (entry !== undefined && entry.agent !== key) return { own, elsewhere: true };
  return { own, elsewhere: agentHasSwitchRead(key, sessionId) !== false };
}

/**
 * Whether a chat's current read record holds a read let through at Record only, so what it sends
 * on carries it. `true` when the record cannot be read.
 *
 * @param sessionId - The chat, by its first id.
 */
export function recordOnlyReadInTurn(sessionId: string): boolean {
  const entry = entryOf(sessionId);
  return entry === 'unreadable' || entry?.stop === 'record-only';
}

/** Whether a chat is a room chat posting a draft a switch-read chat handed it. */
type SwitchReadDrafts = (sessionId: string) => boolean;

let switchReadDrafts: SwitchReadDrafts | undefined;

/**
 * Set how a room chat running a hand-off from a chat the switch let a read through is found
 * (fewer asks D9): the rooms layer keeps that fact with the hand-off, so it outlives the drafting
 * chat's own record. With none set, no chat is one.
 *
 * @param next - The check, or `undefined`.
 */
export function setSwitchReadDrafts(next: SwitchReadDrafts | undefined): void {
  switchReadDrafts = next;
}

/**
 * Whether a chat posts such a draft, failing closed: a check that throws is unreadable, never
 * `false`.
 *
 * @param sessionId - The chat, by the id in hand.
 */
export function postsSwitchReadDraft(sessionId: string): boolean | 'unreadable' {
  try {
    return switchReadDrafts?.(sessionId) === true;
  } catch {
    return 'unreadable';
  }
}

/**
 * End a chat's entry, with its read record: the owner's own clean turn, or a room turn, which
 * works out its own marks. A failed delete is kept in memory, so this process stays strict.
 *
 * @param sessionId - The chat, by its first id.
 */
export function endSwitchReads(sessionId: string): void {
  if (!db) {
    reads.delete(sessionId);
    return;
  }
  if (noRow.has(sessionId) && !reads.has(sessionId)) return;
  try {
    db.delete(sessionSwitchReads).where(eq(sessionSwitchReads.sessionId, sessionId)).run();
    reads.delete(sessionId);
    noRow.add(sessionId);
    if (noRow.size > NO_ROW_MAX) noRow.delete(noRow.values().next().value!);
  } catch (err) {
    warn('could not end a read the switch let through; keeping it', sessionId, err);
  }
}

/**
 * Forget what this process remembers, as a restart does; the saved rows stay.
 *
 * @internal Exported for testing.
 */
export function resetSwitchReads(): void {
  reads.clear();
  noRow.clear();
}
