/**
 * The world a parity cell lives in, built from the real stores so every old check reads
 * what it reads in production: the config's login switch (`auth.enabled`, through a real
 * config manager in a throwaway folder), the auth store's owner account (`readOwnerAccount`,
 * `hasAnyUser`), a fresh rooms subsystem for the route ladder, and the member directory
 * startup wires (`wireMemberDirectory`), which reads the same two stores per call.
 *
 * Nothing is mocked: each cell writes its posture into the real stores before it is asked.
 *
 * @module services/core/member-checks/__tests__/parity/posture
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import { user, type Db } from '@dorkos/db';
import { initAuth } from '../../../auth/index.js';
import { configManager, initConfigManager } from '../../../config-manager.js';
import { createRoomSubsystem, setRoomService } from '../../../../rooms/index.js';
import { wireMemberDirectory } from '../../../../../startup/member-directory.js';
import { setMemberDirectory } from '../../member-directory.js';
import { OTHER_ACCOUNT, OWNER_ACCOUNT, type ParityCell } from './caller-matrix.js';

/** The open world: its folder and its auth database. */
export interface ParityWorld {
  /** The throwaway folder the config and auth live in. */
  readonly dir: string;
  /** The auth database, holding the owner account when a cell has one. */
  readonly authDb: Db;
}

/**
 * Open the world once per file: a config manager and the auth store over a throwaway
 * folder, and the member directory in the slot, as boot wires it.
 */
export function openParityWorld(): ParityWorld {
  const dir = mkdtempSync(join(tmpdir(), 'member-parity-'));
  initConfigManager(dir);
  const authDb = createTestDb();
  initAuth(authDb, dir);
  wireMemberDirectory();
  return { dir, authDb };
}

/**
 * Put a cell's posture in the real stores: login on or off, the owner account there or not
 * (and the other account, for the one cell that signs in as it), and a fresh rooms
 * subsystem, so no author bound in an earlier cell carries over.
 *
 * @param world - The open world.
 * @param cell - The cell to enter.
 */
export function enterPosture(world: ParityWorld, cell: ParityCell): void {
  configManager.set('auth', { enabled: cell.loginOn });
  world.authDb.delete(user).run();
  if (cell.ownerExists) addAccount(world.authDb, OWNER_ACCOUNT, 1);
  if (cell.credential.kind === 'session' && cell.credential.account === 'other') {
    addAccount(world.authDb, OTHER_ACCOUNT, 2);
  }
  setRoomService(createRoomSubsystem({ db: createTestDb() }).service);
}

/** One account, made at `at` (the owner is the earliest). */
function addAccount(db: Db, id: string, at: number): void {
  db.insert(user)
    .values({
      id,
      name: id,
      email: `${id}@parity.test`,
      createdAt: new Date(at),
      updatedAt: new Date(at),
    })
    .run();
}

/**
 * Close the world: empty the directory's slot and remove the folder.
 *
 * @param world - The world to close.
 */
export function closeParityWorld(world: ParityWorld): void {
  setMemberDirectory(undefined);
  configManager.set('auth', { enabled: false });
  rmSync(world.dir, { recursive: true, force: true });
}
