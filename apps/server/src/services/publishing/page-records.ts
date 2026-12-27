/**
 * What the app keeps about each page it published (spec `publish-and-share`
 * §4.2, §8.5): the source a page was copied from, so an update copies it
 * again, and for each version which turn saved it and whether that turn had
 * read words from outside. DorkOS Publish keeps the page itself; this is only
 * the app's half, so it stays small: one JSON file under the data directory,
 * `{dorkHome}/publishing/pages.json`, written whole and atomically (a temp
 * file and a rename), every read and write in turn behind one in-process lock.
 *
 * A file that cannot be read as JSON, or does not match the schema, is never
 * taken as empty and written over: it is moved aside, whole, as
 * `pages.json.corrupt-<time>`, with a warning, and the store starts fresh.
 *
 * It holds no key, no link, no password and no file contents.
 *
 * @module services/publishing/page-records
 */
import { readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { withFileLock } from '@dorkos/shared/atomic-write';
import { PageSourceSchema, type PageSource } from '@dorkos/shared/publishing-schemas';

import { logger } from '../../lib/logger.js';

/** Who saved one version, as the app recorded it. */
const VersionProvenanceSchema = z.object({
  /** The `dork:` reference of who saved it: an agent, a person, or null when unknown. */
  savedBy: z.string().nullable(),
  /** The chat whose turn saved it, as a `dork:chat:` reference, or null for none. */
  chat: z.string().nullable(),
  /**
   * The room it counts for, as a `dork:room:` reference, or null for none. Absent on a version
   * saved before this was kept. Any string is taken here, and the reference is checked when it
   * is read: a strict pattern would let one bad value set the whole file aside.
   */
  room: z.string().nullable().optional(),
  /** Whether that turn had read words from outside the team. */
  readOutsideWords: z.boolean(),
  /** When it was saved, ISO 8601. */
  at: z.string(),
});

/** Who saved one version. */
export type VersionProvenance = z.infer<typeof VersionProvenanceSchema>;

/** The app's half of one page. */
const PageRecordSchema = z.object({
  source: PageSourceSchema,
  /** By version number, as a string key. */
  versions: z.record(z.string(), VersionProvenanceSchema),
});

/** The app's half of one page. */
export type PageRecord = z.infer<typeof PageRecordSchema>;

const FileSchema = z.object({ pages: z.record(z.string(), PageRecordSchema) });

type PagesFile = z.infer<typeof FileSchema>;

/**
 * One version saved, with the versions DorkOS Publish deleted in the same commit.
 *
 * @internal Exported for testing.
 */
export interface SavedVersion {
  readonly source: PageSource;
  readonly version: number;
  readonly provenance: VersionProvenance;
  /** The versions the commit answered as deleted (`deletedVersions`); dropped here too. */
  readonly deleted: readonly number[];
}

/** The room worked out for one version that had no stamp. */
export interface FoundRoom {
  /** The version's number, as its key in the record. */
  readonly version: string;
  /** The chat the room was worked out from, as the version names it. */
  readonly chat: string | null;
  /** Its room, as a `dork:room:` reference. */
  readonly room: string;
}

/** Where the app's half of its pages is kept. */
export interface PageRecordStore {
  /** The record for one page, or `undefined` when the app has none. */
  get(pageId: string): Promise<PageRecord | undefined>;
  /** Every record, by page id: one read for a list of pages. */
  all(): Promise<Readonly<Record<string, PageRecord>>>;
  /** Record a page's source and one version's provenance, and drop the deleted ones. */
  saveVersion(pageId: string, saved: SavedVersion): Promise<void>;
  /**
   * Stamp rooms worked out for versions saved without a stamp, by page id, in one write. A
   * version that is gone, names another chat, or has a stamp by now ("none" included), is left
   * as it is.
   */
  keepRooms(found: Readonly<Record<string, FoundRoom>>): Promise<void>;
  /** Forget a page taken down. */
  forget(pageId: string): Promise<void>;
}

/** Whether a read failed only because the file is not there yet. */
function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

/** The file's records, or `undefined` when its text is not JSON of the schema. */
function parsePages(text: string): PagesFile | undefined {
  try {
    const parsed = FileSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The store over one file.
 *
 * @param dorkHome - The data directory.
 * @param now - The clock, for the name a bad file is moved aside under.
 */
export function createPageRecordStore(
  dorkHome: string,
  now: () => Date = () => new Date()
): PageRecordStore {
  const file = path.join(dorkHome, 'publishing', 'pages.json');

  /** Move a bad file aside, whole, so nothing it held is lost. Inside the lock. */
  async function setAside(): Promise<void> {
    const aside = `${file}.corrupt-${now().toISOString().replace(/[:.]/g, '-')}`;
    await rename(file, aside);
    logger.warn('[publishing] the page records could not be read; kept them aside', {
      keptAs: path.basename(aside),
    });
  }

  /** Read the file. Inside the lock. */
  async function load(): Promise<PagesFile> {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if (isMissing(error)) return { pages: {} };
      throw error;
    }
    const pages = parsePages(text);
    if (pages) return pages;
    await setAside();
    return { pages: {} };
  }

  function read<T>(pick: (all: PagesFile) => T): Promise<T> {
    return withFileLock(file, async () => pick(await load()));
  }

  /** Change the records and write them, unless `fn` answers false: nothing changed. */
  function change(fn: (all: PagesFile) => void | false): Promise<void> {
    return withFileLock(file, async (write) => {
      const all = await load();
      if (fn(all) === false) return;
      await write(`${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    });
  }

  return {
    get: (pageId) => read((all) => all.pages[pageId]),
    all: () => read((all) => all.pages),
    saveVersion(pageId, { source, version, provenance, deleted }) {
      return change((all) => {
        const versions = { ...all.pages[pageId]?.versions, [String(version)]: provenance };
        for (const gone of deleted) delete versions[String(gone)];
        all.pages[pageId] = { source, versions };
      });
    },
    keepRooms(found) {
      return change((all) => {
        let changed = false;
        for (const [pageId, { version, chat, room }] of Object.entries(found)) {
          const saved = all.pages[pageId]?.versions[version];
          if (!saved || saved.chat !== chat || saved.room !== undefined) continue;
          saved.room = room;
          changed = true;
        }
        return changed ? undefined : false;
      });
    },
    forget(pageId) {
      return change((all) => {
        delete all.pages[pageId];
      });
    },
  };
}
