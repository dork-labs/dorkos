/**
 * Which migrations an older release's data folder has, for `seed.ts`.
 *
 * @module smoke-data-update/journal
 */
import { readFileSync } from 'fs';

/** One entry of a Drizzle migration journal. */
export interface JournalEntry {
  /** Journal position. */
  idx: number;
  /** When the migration was generated; the ledger's `created_at`. */
  when: number;
  /** The migration's name, its `.sql` file without the extension. */
  tag: string;
}

/** A Drizzle migration journal (`meta/_journal.json`). */
export interface Journal {
  /** Every migration, in order. */
  entries: JournalEntry[];
}

/**
 * Read a journal file.
 *
 * @param file - Path to a `_journal.json`.
 */
export function readJournal(file: string): Journal {
  return JSON.parse(readFileSync(file, 'utf-8')) as Journal;
}

/**
 * The migrations the base release shipped, as the head's journal lists them.
 *
 * Migrations are append-only, so the base's list must be the start of the
 * head's. When the head adds none, the newest one is left pending instead, so
 * there is always a real update to run.
 *
 * @param head - The head's journal.
 * @param base - The base release's journal.
 * @returns The entries to apply, and whether the fallback was taken.
 * @throws If the base is not the start of the head.
 */
export function baseEntries(
  head: Journal,
  base: Journal
): { applied: JournalEntry[]; fallback: boolean } {
  const baseTags = base.entries.map((entry) => entry.tag);
  const headTags = head.entries.slice(0, baseTags.length).map((entry) => entry.tag);
  const mismatch = baseTags.findIndex((tag, i) => headTags[i] !== tag);
  if (mismatch !== -1) {
    throw new Error(
      `The base release's migration ${mismatch + 1} (${baseTags[mismatch]}) is not the head's ` +
        `(${headTags[mismatch] ?? 'none'}). Shipped migrations are append-only; one was changed.`
    );
  }
  const applied = head.entries.slice(0, baseTags.length);
  if (applied.length < head.entries.length) return { applied, fallback: false };
  return { applied: applied.slice(0, -1), fallback: true };
}
