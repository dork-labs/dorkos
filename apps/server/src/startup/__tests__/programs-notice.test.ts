/**
 * The owner's carried-over notice on the real notification service and store
 * (DOR-5313), through the port boot wires (`startup/programs.ts`): one open
 * row however often boot looks again, a restart included, and closed once the
 * last carried-over key's reach is set.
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
import { syncCarriedOverNotice } from '../../services/core/auth/programs/carried-over-notice.js';
import { writeProgram } from '../../services/core/auth/programs/program-store.js';
import { carriedOverNotice } from '../programs.js';

let home: string;
let db: Db;

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), 'dorkos-programs-notice-'));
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
    expect(syncCarriedOverNotice(db, 'owner', carriedOverNotice())).toBe('raised');
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]!.title).toBe('Old calendar sync kept access to all chats');

    // A restart: the wiring is built again and reads what the Inbox holds.
    const afterRestart = carriedOverNotice();
    expect(syncCarriedOverNotice(db, 'owner', afterRestart)).toBe('unchanged');
    expect(syncCarriedOverNotice(db, 'owner', afterRestart)).toBe('unchanged');
    expect(rows()).toHaveLength(1);
    expect(unresolvedStanding('program.carried_over')).toHaveLength(1);

    writeProgram(db, 'key-1', { reach: 'all' }, 'owner');
    expect(syncCarriedOverNotice(db, 'owner', afterRestart)).toBe('resolved');
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(unresolvedStanding('program.carried_over')).toEqual([]);
    expect(rows()[1]!.title).toBe('Every program from before the update is set');
  });
});
