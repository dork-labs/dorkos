/**
 * The notice that this install's id file is missing after agents were folded
 * from it (DOR-5604, review S-2), on the real notification service and store:
 * raised once however often boot asks, naming the file, and never while the id
 * is there.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, notifications, runMigrations, type Db } from '@dorkos/db';
import {
  forbidInstanceIdCreation,
  INSTANCE_ID_FILENAME,
  resetInstanceIdCreationForTests,
} from '../../../../lib/instance-id.js';
import { NotificationService, setNotificationService } from '../../notification-service.js';
import { NotificationStore } from '../../notification-store.js';
import { raiseInstallIdMissing } from '../install-id-missing.js';

let home: string;
let db: Db;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'dorkos-install-id-notice-'));
  db = createDb(path.join(home, 'dork.db'));
  runMigrations(db);
  setNotificationService(new NotificationService(new NotificationStore(db)));
});
afterEach(() => {
  setNotificationService(null);
  resetInstanceIdCreationForTests();
  rmSync(home, { recursive: true, force: true });
});

/** Every row of the kind. */
function rows() {
  return db
    .select()
    .from(notifications)
    .all()
    .filter((row) => row.kind === 'install.id_missing');
}

describe('the missing install id notice', () => {
  it('tells the person once which file to restore', async () => {
    forbidInstanceIdCreation();

    raiseInstallIdMissing();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    // A second start in the same Inbox says nothing new.
    raiseInstallIdMissing();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.title).toBe(
      'Some agents and connections are paused: a DorkOS file is missing or can’t be read.'
    );
    expect(rows()[0]!.body).toBe(
      `Restore ${INSTANCE_ID_FILENAME} to the DorkOS data folder, then restart. No backup? Ask for help.`
    );
  });

  it('says nothing while the id is there', async () => {
    raiseInstallIdMissing();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rows()).toEqual([]);
  });
});
