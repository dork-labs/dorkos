/**
 * The owner's carried-over notice on the real notification service and store
 * (DOR-5313), through boot's own wiring (`wirePrograms`): one open row however
 * often boot looks again, a restart included, and closed once the last
 * carried-over key's reach is set. The notices about files stand beside it.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultKeyHasher } from '@better-auth/api-key';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apikey,
  createDb,
  notifications,
  programCallers,
  runMigrations,
  type Db,
} from '@dorkos/db';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';

import {
  NotificationService,
  setNotificationService,
  unresolvedStanding,
} from '../../services/notifications/notification-service.js';
import { NotificationStore } from '../../services/notifications/notification-store.js';
import { writeProgram } from '../../services/core/auth/programs/program-store.js';
import { setCallerOwnerReader } from '../../routes/capability-caller.js';
import { wirePrograms } from '../programs.js';

let home: string;
let db: Db;

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), 'dorkos-programs-notice-'));
  vi.stubEnv('DORK_HOME', home);
  setCallerOwnerReader(() => 'owner');
  db = createDb(path.join(home, 'dork.db'));
  runMigrations(db);
  setNotificationService(new NotificationService(new NotificationStore(db)));
  const when = new Date(Date.UTC(2026, 10, 1));
  db.insert(apikey)
    .values({
      id: 'key-1',
      name: 'Old calendar sync',
      start: 'dk_ab',
      referenceId: 'owner',
      key: await defaultKeyHasher('made-up-bearer'),
      createdAt: when,
      updatedAt: when,
    })
    .run();
  db.insert(programCallers)
    .values({ keyId: 'key-1', reach: 'all', carriedOver: true, updatedAt: when.toISOString() })
    .run();
});
afterEach(() => {
  setNotificationService(null);
  setCallerOwnerReader(() => null);
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

/** Every row of the kind, oldest first. */
function rows(kind = 'program.carried_over') {
  return db
    .select()
    .from(notifications)
    .all()
    .filter((row) => row.kind === kind);
}

describe('the carried-over notice on the real Inbox', () => {
  it('opens one row, keeps it one across a restart, and closes it once the reach is set', async () => {
    // Boot: building the programs' deps looks at the notice.
    wirePrograms(db);
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]!.title).toBe('Old calendar sync kept access to all chats');

    // A restart: the wiring is built again and reads what the Inbox holds.
    const { programDeps } = wirePrograms(db);
    programDeps.onChange?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rows()).toHaveLength(1);
    expect(unresolvedStanding('program.carried_over')).toHaveLength(1);

    writeProgram(db, 'key-1', { reach: 'all' }, 'owner');
    programDeps.onChange?.();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(unresolvedStanding('program.carried_over')).toEqual([]);
    expect(rows()[1]!.title).toBe('Every program from before the update is set');
  });
});

describe('the notices about files on the real Inbox', () => {
  /** A key with a row, as an owner left it before the switch: files never asked about. */
  async function add(id: string, row: { reach: 'own' | 'all'; level?: string }, secret = id) {
    const when = new Date(Date.UTC(2026, 10, 2));
    const key = await defaultKeyHasher(secret);
    db.insert(apikey)
      .values({ id, name: id, referenceId: 'owner', key, createdAt: when, updatedAt: when })
      .run();
    db.insert(programCallers)
      .values({ keyId: id, reach: row.reach, levelJson: row.level, updatedAt: when.toISOString() })
      .run();
  }
  const ACT = JSON.stringify(PROGRAM_LEVELS.Act);
  const FULL = JSON.stringify(PROGRAM_LEVELS['Full autonomy']);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  it('names each program to set, once, and closes when its files are set', async () => {
    await add('Release helper', { reach: 'all', level: FULL });
    await add('Command line', { reach: 'all' }, 'made-up-saved-key');
    writeFileSync(path.join(home, 'api-key'), 'made-up-saved-key');
    const { programDeps } = wirePrograms(db);
    await vi.waitFor(() => expect(rows('program.files_unset')).toHaveLength(1));
    // Not the one at Full, which has files, nor the command line's own key.
    expect(rows('program.files_unset')[0]!.title).toBe(
      'Files are now a separate choice for Old calendar sync'
    );
    wirePrograms(db);
    await settle();
    expect(rows('program.files_unset')).toHaveLength(1);

    writeProgram(db, 'key-1', { files: false }, 'owner');
    programDeps.onChange?.();
    await vi.waitFor(() => expect(unresolvedStanding('program.files_unset')).toEqual([]));
    // Lowered from Full, its files are off and were never asked about.
    writeProgram(db, 'Release helper', { level: null }, 'owner');
    programDeps.onChange?.();
    await vi.waitFor(() => expect(unresolvedStanding('program.files_unset')).toHaveLength(1));
  });

  it('tells the owner once about programs set to Its own chats that could add agents', async () => {
    await add('Nightly report', { reach: 'own', level: ACT });
    await add('Reader', { reach: 'own' });
    wirePrograms(db);
    await vi.waitFor(() => expect(rows('program.own_chats_files')).toHaveLength(1));
    expect(rows('program.own_chats_files')[0]!.title).toBe(
      'Nightly report can’t add folders as agents'
    );
    await settle();
    wirePrograms(db);
    await settle();
    expect(rows('program.own_chats_files')).toHaveLength(1);
  });
});
