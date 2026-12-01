/**
 * Which key is the command line's own: the one saved in `<dork home>/api-key`
 * (spec `send-to-an-agent` §7.4, DOR-5313).
 *
 * That key always runs at the lowest level with its words marked, whatever its
 * program row says, and `program.update` refuses to raise it or trust its
 * words. The server learns which key it is by hashing the file's key the way
 * Better Auth stores keys and looking the hash up: at boot, and again whenever
 * the file changes (its size, time or inode). Only the key's record id is held,
 * in memory; the key itself is read, hashed and dropped. The file stays on the
 * data folder's secrets list (`protected-paths.ts`), so no agent reads it.
 *
 * @module services/core/auth/programs/saved-key
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { defaultKeyHasher } from '@better-auth/api-key';
import { apikey, eq, type Db } from '@dorkos/db';

import { logger } from '../../../../lib/logger.js';

/** The file the CLI saves its key in, inside the data folder. */
export const SAVED_KEY_FILE = 'api-key';

/** The command line's saved key, as the server knows it. */
export interface SavedKeyRef {
  /** Read the file again now, as at boot. */
  refresh(): Promise<void>;
  /**
   * The saved key's record id, or `undefined` for none (no file, or a key no
   * row holds). Re-reads the file first when it changed since it was last read.
   */
  id(): Promise<string | undefined>;
  /**
   * The id as last read, answered at once: for a check that cannot wait, such
   * as a hold's sheet. A changed file starts a re-read for the next call; the
   * handler's own check reads {@link id}.
   */
  idNow(): string | undefined;
}

/** What tells one version of the file from another, without reading it. */
function stampOf(file: string): string | null {
  try {
    const stat = statSync(file);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return null;
  }
}

/**
 * Track the command line's saved key in `dorkHome`.
 *
 * @param db - The server's database, whose key table holds each key's hash.
 * @param dorkHome - The data folder (`lib/dork-home.ts`).
 */
export function createSavedKeyRef(db: Db, dorkHome: string): SavedKeyRef {
  const file = path.join(dorkHome, SAVED_KEY_FILE);
  let stamp: string | null | undefined;
  let keyId: string | undefined;

  /** The id the file names now, or `undefined`; reads and hashes, assigns nothing. */
  async function lookUp(): Promise<string | undefined> {
    let key: string;
    try {
      key = readFileSync(file, 'utf8').trim();
    } catch {
      return undefined;
    }
    if (key.length === 0) return undefined;
    try {
      const hashed = await defaultKeyHasher(key);
      return db.select({ id: apikey.id }).from(apikey).where(eq(apikey.key, hashed)).get()?.id;
    } catch (err) {
      // Never the key or the hash: only that it could not be looked up.
      logger.warn('[Programs] Could not look up the command line’s saved key', {
        reason: err instanceof Error ? err.name : 'unknown',
      });
      return undefined;
    }
  }

  /** How many reads have started; only the newest one may assign. */
  let started = 0;

  /**
   * Read the file again. The id is assigned once, after the hash, so a call
   * made while it re-reads sees the last id, never a blank one. Reads can
   * overlap: one that a newer read has overtaken drops its result, so an
   * older file never wins.
   */
  async function read(): Promise<void> {
    const mine = ++started;
    const next = stampOf(file);
    const id = next === null ? undefined : await lookUp();
    if (mine !== started) return;
    stamp = next;
    keyId = id;
  }

  /** The newest read started, which every waiting caller follows. */
  let latest: Promise<void> = Promise.resolve();
  const refresh = (): Promise<void> => (latest = read());

  return {
    refresh,
    async id() {
      if (stamp === undefined || stampOf(file) !== stamp) void refresh();
      // Wait for the newest read, even one started while waiting.
      for (let seen = latest; ; seen = latest) {
        await seen;
        if (seen === latest) return keyId;
      }
    },
    idNow() {
      // Starts a re-read when the file changed, for the next call; answers now.
      if (stamp !== undefined && stampOf(file) !== stamp) void refresh();
      return keyId;
    },
  };
}
