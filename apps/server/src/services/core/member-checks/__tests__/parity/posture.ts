/**
 * The world a parity cell lives in, built from the real stores so every old check reads what
 * it reads in production: the login switch (a real config manager in a throwaway folder),
 * the auth store's owner account, a fresh rooms subsystem for the route ladder, and the member
 * directory startup wires (`wireMemberDirectory`), which reads the same stores per call.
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
  readonly dir: string;
  readonly authDb: Db;
}

/** Open the world once per file: config and auth over a throwaway folder, the directory wired. */
export function openParityWorld(): ParityWorld {
  const dir = mkdtempSync(join(tmpdir(), 'member-parity-'));
  initConfigManager(dir);
  const authDb = createTestDb();
  initAuth(authDb, dir);
  wireMemberDirectory();
  return { dir, authDb };
}

/** Put a cell's posture in the real stores, with fresh rooms so no earlier author carries over. */
export function enterPosture(world: ParityWorld, cell: ParityCell): void {
  configManager.set('auth', { enabled: cell.loginOn });
  world.authDb.delete(user).run();
  const accounts = [cell.ownerExists && OWNER_ACCOUNT];
  if (cell.credential.kind === 'session' && cell.credential.account === 'other') {
    accounts.push(OTHER_ACCOUNT);
  }
  accounts.forEach((id, at) => {
    if (!id) return;
    const made = new Date(at + 1); // the owner is the earliest account
    const row = { id, name: id, email: `${id}@parity.test`, createdAt: made, updatedAt: made };
    world.authDb.insert(user).values(row).run();
  });
  setRoomService(createRoomSubsystem({ db: createTestDb() }).service);
}

/** Close the world: empty the directory's slot and remove the folder. */
export function closeParityWorld(world: ParityWorld): void {
  setMemberDirectory(undefined);
  configManager.set('auth', { enabled: false });
  rmSync(world.dir, { recursive: true, force: true });
}
