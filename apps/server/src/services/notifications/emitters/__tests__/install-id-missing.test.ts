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
  INSTANCE_ID_FILENAME,
  markInstanceIdUnusable,
  resetInstanceIdCreationForTests,
} from '../../../../lib/instance-id.js';
import { NotificationService, setNotificationService } from '../../notification-service.js';
import { NotificationStore } from '../../notification-store.js';
import {
  noteAgentIdFoldConflict,
  raiseInstallIdMissing,
  resetAgentIdFoldConflictForTests,
} from '../install-id-missing.js';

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
  resetAgentIdFoldConflictForTests();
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
    markInstanceIdUnusable();

    raiseInstallIdMissing();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    // A second start in the same Inbox says nothing new.
    raiseInstallIdMissing();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(rows()).toHaveLength(1);
    // Only what is surely paused (DOR-5632): a folded agent runs.
    expect(rows()[0]!.title).toBe(
      'Connections are paused: a DorkOS file is missing, changed or can’t be read.'
    );
    expect(rows()[0]!.body).toBe(
      `Some agents wait too. Restore the original ${INSTANCE_ID_FILENAME} to the DorkOS data folder, then restart.`
    );
  });

  it('tells the person once when two of the fold’s records disagree (DOR-5632, P2)', async () => {
    noteAgentIdFoldConflict(['/agents/support', '/agents/copy', '/agents/support']);

    raiseInstallIdMissing();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    raiseInstallIdMissing();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(rows()).toHaveLength(1);
    // Held at the defaults, not paused: the agents run, and nothing lifts it.
    expect(rows()[0]!.title).toBe(
      'Two records claim one agent’s id, so both agents keep only default settings.'
    );
    expect(rows()[0]!.body).toBe(
      [
        'Nothing was picked for you. Ask for help before you change either folder.',
        '/agents/support',
        '/agents/copy',
      ].join('\n')
    );
  });

  it('shows a hidden character in a held agent’s folder by its code point', async () => {
    noteAgentIdFoldConflict([
      '/agents/support\u202Etxt.exe',
      '/agents/two\nlines',
      '/agents/next\u0085line',
    ]);

    raiseInstallIdMissing();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));

    expect(rows()[0]!.body!.split('\n').slice(1)).toEqual([
      '/agents/support<U+202E>txt.exe',
      '/agents/two<U+000A>lines',
      '/agents/next<U+0085>line',
    ]);
  });

  it('tells the person about a second conflict with other folders inside the 30 days', async () => {
    noteAgentIdFoldConflict(['/agents/support', '/agents/copy']);
    raiseInstallIdMissing();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));

    // The same pair in another order is the same conflict.
    noteAgentIdFoldConflict(['/agents/copy', '/agents/support']);
    raiseInstallIdMissing();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rows()).toHaveLength(1);

    noteAgentIdFoldConflict(['/agents/helper', '/agents/helper-copy']);
    raiseInstallIdMissing();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
  });

  it('says nothing while the id is there', async () => {
    raiseInstallIdMissing();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rows()).toEqual([]);
  });
});
