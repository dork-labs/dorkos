/**
 * The small records kept beside connections.json, each in a file of its own and keyed by owner
 * and ref: "not found" since (DOR-2334), undelivered when gone (DOR-2575), who in a space may
 * wake this owner's agents (spec `official-community-space` D9), and where DorkOS saved that
 * itself. They are not on the connection
 * record because an older DorkOS parses connections.json strictly and would fail on a field it
 * does not know.
 *
 * `connection-store.ts` owns the one writer's lock; nothing here takes it.
 *
 * @module services/communities/remote/connection-store/side-records
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/**
 * `not-found-since.json` holds the ISO time of the first `404 NOT_FOUND`,
 * `undelivered-when-gone.json` how many agent posts never arrived when the community was found
 * deleted or taken down, `wake-agents-from.json` who in a space may wake this owner's agents, and
 * `wake-set-by-dorkos.json` where DorkOS saved that and the owner has not picked since.
 */
const SIDE_RECORDS = {
  'not-found': {
    file: 'not-found-since.json',
    schema: z.record(z.string(), z.iso.datetime()),
  },
  undelivered: {
    file: 'undelivered-when-gone.json',
    schema: z.record(z.string(), z.number().int().positive()),
  },
  wake: { file: 'wake-agents-from.json', schema: z.record(z.string(), z.enum(['me', 'members'])) },
  'wake-set-by-dorkos': {
    file: 'wake-set-by-dorkos.json',
    schema: z.record(z.string(), z.literal(true)),
  },
} as const;

/** One side record, by name. */
export type SideRecordName = keyof typeof SIDE_RECORDS;

/** What one side record holds, by owner and ref. */
export type SideEntries<Name extends SideRecordName> = z.infer<
  (typeof SIDE_RECORDS)[Name]['schema']
>;

/** Reads and atomically replaces the side records in one directory. */
export class ConnectionSideRecords {
  /**
   * Read and write the side records of one connection store.
   *
   * @param directory - The folder connections.json is in.
   */
  constructor(private readonly directory: string) {}

  private file(name: SideRecordName): string {
    return path.join(this.directory, SIDE_RECORDS[name].file);
  }

  /**
   * Every entry of one side record; a missing file holds none.
   *
   * @param name - The side record.
   */
  async read<Name extends SideRecordName>(name: Name): Promise<SideEntries<Name>> {
    try {
      return SIDE_RECORDS[name].schema.parse(
        JSON.parse(await readFile(this.file(name), 'utf8'))
      ) as SideEntries<Name>;
    } catch (error) {
      // Missing or unreadable: nothing recorded, so nothing is shown. Except who may wake
      // agents, where nothing recorded is an answer of its own: only a missing file reads as
      // that, so a failed read keeps the gate's last answer and a write never lands on a blank.
      if (name === 'wake' && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return {} as SideEntries<Name>;
    }
  }

  /**
   * Replace one side record. Called only inside the connection store's lock.
   *
   * @param name - The side record.
   * @param entries - Everything it holds from now on.
   */
  async write(name: SideRecordName, entries: Record<string, unknown>): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = path.join(this.directory, `.${name}-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(entries), { mode: 0o600, flag: 'wx' });
      await rename(temporary, this.file(name));
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
