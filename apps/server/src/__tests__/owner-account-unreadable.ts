/**
 * An owner account that exists but cannot be read (member checks G8a, the one exception cell):
 * the real auth store over a throwaway database holding one owner account, whose read can be
 * made to THROW, as production's `readOwnerAccount` does when its store fails (the read the
 * member directory is wired with, `startup/member-directory.ts`). No module is mocked: the
 * owner table is renamed away, so the store's own query fails, and renamed back to mend it.
 *
 * @module __tests__/owner-account-unreadable
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { user } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { initAuth } from '../services/core/auth/index.js';

/** The owner account's id in this world. */
export const UNREADABLE_OWNER_ACCOUNT = 'acct-owner';

/** A world whose owner account exists, and whose read can be broken and mended. */
export interface OwnerAccountWorld {
  /** Make the owner read throw. */
  breakRead(): void;
  /** Make the owner read work again. */
  mendRead(): void;
  /** Mend the read, remove the owner account, and remove the world's folder. */
  close(): void;
}

/** Open the world: the auth store over a fresh database with one owner account in it. */
export function openOwnerAccountWorld(): OwnerAccountWorld {
  const dir = mkdtempSync(join(tmpdir(), 'owner-unreadable-'));
  const db = createTestDb();
  initAuth(db, dir);
  const made = new Date(1);
  db.insert(user)
    .values({
      id: UNREADABLE_OWNER_ACCOUNT,
      name: 'Owner',
      email: 'owner@unreadable.test',
      createdAt: made,
      updatedAt: made,
    })
    .run();
  let broken = false;
  const world: OwnerAccountWorld = {
    breakRead() {
      if (broken) return;
      db.run(sql`ALTER TABLE "user" RENAME TO "user_unreadable"`);
      broken = true;
    },
    mendRead() {
      if (!broken) return;
      db.run(sql`ALTER TABLE "user_unreadable" RENAME TO "user"`);
      broken = false;
    },
    close() {
      world.mendRead();
      // No owner account outlives the world: a later test in the file would otherwise read
      // this one as the install's owner (member checks G8b reads it for every room viewer).
      db.delete(user).run();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return world;
}
