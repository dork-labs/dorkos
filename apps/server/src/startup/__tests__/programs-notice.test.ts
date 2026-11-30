/**
 * The owner's carried-over notice on the real notification service and store
 * (DOR-5313), through boot's own wiring (`wirePrograms`): one open row however
 * often boot looks again, a restart included, and closed once the last
 * carried-over key's reach is set.
 */
import { mkdtempSync, rmSync } from 'node:fs';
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
function rows() {
  return db
    .select()
    .from(notifications)
    .all()
    .filter((row) => row.kind === 'program.carried_over');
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
