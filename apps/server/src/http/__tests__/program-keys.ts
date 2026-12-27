/**
 * Real per-user API keys for a test served through the real `/api` chain.
 *
 * The session gate verifies a presented key in every posture (DOR-5313), so a
 * route test that stands for "a program with a key" needs a key the gate can
 * verify: Better Auth, real, on a throwaway database and data folder, holding
 * each key under the record id and owner the test names. A bearer the test did
 * not list is refused `401` by the gate, as a real one would be.
 *
 * @module http/__tests__/program-keys
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultKeyHasher } from '@better-auth/api-key';
import { afterAll, beforeAll } from 'vitest';
import { apikey, createDb, programCallers, runMigrations } from '@dorkos/db';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { initAuth } from '../../services/core/auth/index.js';

/** One key: what the caller sends, and the record it verifies as. */
export interface ProgramKey {
  /** The `Authorization: Bearer` value. */
  readonly bearer: string;
  /** The key's record id (`RequestUser.credentialId`). */
  readonly keyId: string;
  /** The account that owns it (`RequestUser.userId`). */
  readonly userId: string;
}

/**
 * Make the gate verify exactly these keys, until the returned function runs.
 *
 * @param keys - The keys the gate should know.
 * @returns A function that closes the database and removes the data folder.
 */
export async function serveProgramKeys(keys: readonly ProgramKey[]): Promise<() => void> {
  const home = mkdtempSync(path.join(tmpdir(), 'dorkos-program-keys-'));
  const db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  initAuth(db, home);
  const now = new Date();
  for (const key of keys) {
    db.insert(apikey)
      .values({
        id: key.keyId,
        referenceId: key.userId,
        name: key.keyId,
        key: await defaultKeyHasher(key.bearer),
        enabled: true,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }
  return () => {
    db.$client.close();
    rmSync(home, { recursive: true, force: true });
  };
}

/**
 * Serve these keys for the whole file: {@link serveProgramKeys} in a
 * `beforeAll`, closed in an `afterAll`. Call it at the top level of a test file.
 *
 * @param keys - The keys the gate should know.
 */
export function useProgramKeys(keys: readonly ProgramKey[]): void {
  let close: () => void = () => {};
  beforeAll(async () => {
    close = await serveProgramKeys(keys);
  });
  afterAll(() => close());
}

/**
 * Write one live key straight into a running server's own store, for a test
 * that boots the server as a child process and so cannot hand it keys. The
 * key's record is `key-<bearer>`, owned by `user-program`.
 *
 * @param dbPath - The server's database file (`<dork home>/dork.db`).
 * @param bearer - The `Authorization: Bearer` value the key is.
 * @param reach - The reach its owner set. Left out, the key has no row: its own chats.
 */
export async function writeProgramKey(
  dbPath: string,
  bearer: string,
  reach?: 'own' | 'all'
): Promise<void> {
  const db = createDb(dbPath);
  const now = new Date();
  db.insert(apikey)
    .values({
      id: `key-${bearer}`,
      referenceId: 'user-program',
      key: await defaultKeyHasher(bearer),
      enabled: true,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  if (reach) {
    db.insert(programCallers)
      .values({ keyId: `key-${bearer}`, reach, updatedAt: now.toISOString() })
      .run();
  }
  db.$client.close();
}

/**
 * Raise every key a running server holds to Full autonomy, for a test about
 * something other than levels: a key starts with no level, which can only read.
 * A key with no reach set keeps its own chats.
 *
 * @param dorkHome - The server's data folder.
 */
export function raiseEveryKeyToFull(dorkHome: string): void {
  const db = createDb(path.join(dorkHome, 'dork.db'));
  const level = JSON.stringify(PROGRAM_LEVELS['Full autonomy']);
  db.$client
    .prepare(
      `INSERT INTO program_callers (key_id, level_json, words_trusted, reach, updated_at)
       SELECT id, ?, 0, 'own', 'now' FROM apikey WHERE true
       ON CONFLICT (key_id) DO UPDATE SET level_json = excluded.level_json`
    )
    .run(level);
  db.$client.close();
}
