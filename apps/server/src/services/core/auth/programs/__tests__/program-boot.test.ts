/**
 * What boot does for programs (DOR-5313): it learns which key is the command
 * line's own from `<dork home>/api-key`, sweeps rows whose key is gone, and
 * tells the owner, by name, about the programs an upgrade carried over until
 * each is set. On a real database with real migrations.
 */
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultKeyHasher } from '@better-auth/api-key';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { apikey, createDb, programCallers, runMigrations, type Db } from '@dorkos/db';

import {
  notificationEntry,
  resolvePerKind,
} from '../../../../notifications/notification-registry.js';
import { sayCarriedOverPrograms } from '../carried-over-notice.js';
import { createSavedKeyRef } from '../saved-key.js';
import { getProgram, sweepOrphanedPrograms, writeProgram } from '../program-store.js';

const dirs: string[] = [];
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

let db: Db;
let home: string;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'dorkos-program-boot-'));
  dirs.push(home);
  db = createDb(path.join(home, 'dork.db'));
  runMigrations(db);
});

/** A key row, owned by `owner`, holding `bearer`'s hash. */
async function key(id: string, bearer: string, name: string | null = id, at = 1) {
  const when = new Date(Date.UTC(2026, 10, at));
  db.insert(apikey)
    .values({
      id,
      name,
      start: 'dk_ab',
      referenceId: 'owner',
      key: await defaultKeyHasher(bearer),
      createdAt: when,
      updatedAt: when,
    })
    .run();
}

/** A carried-over row, as the upgrade wrote one. */
function carried(id: string) {
  db.insert(programCallers)
    .values({ keyId: id, reach: 'all', carriedOver: true, updatedAt: new Date().toISOString() })
    .run();
}

describe('the command line’s saved key', () => {
  it('is the key the file holds, read again when the file changes, and none without a file', async () => {
    await key('key-a', 'bearer-a');
    await key('key-b', 'bearer-b');
    const saved = createSavedKeyRef(db, home);
    expect(await saved.id()).toBeUndefined();
    writeFileSync(path.join(home, 'api-key'), 'bearer-a\n');
    expect(await saved.id()).toBe('key-a');
    writeFileSync(path.join(home, 'api-key'), 'bearer-b-and-longer\n');
    expect(await saved.id()).toBeUndefined();
    writeFileSync(path.join(home, 'api-key'), 'bearer-b');
    expect(await saved.id()).toBe('key-b');
    unlinkSync(path.join(home, 'api-key'));
    expect(await saved.id()).toBeUndefined();
  });
});

describe('the boot sweep', () => {
  it('removes a row whose key is gone, and keeps the rest', async () => {
    await key('key-kept', 'kept');
    carried('key-kept');
    db.$client.pragma('foreign_keys = OFF');
    db.insert(programCallers).values({ keyId: 'key-gone', updatedAt: 'now' }).run();
    db.$client.pragma('foreign_keys = ON');
    expect(sweepOrphanedPrograms(db)).toBe(1);
    expect(
      db
        .select()
        .from(programCallers)
        .all()
        .map((row) => row.keyId)
    ).toEqual(['key-kept']);
  });
});

describe('the owner’s carried-over notice', () => {
  it('names what is left, oldest first, and stops once each is set', async () => {
    await key('key-1', 'one', 'Nightly report', 1);
    await key('key-2', 'two', null, 2);
    await key('key-3', 'three', 'Set already', 3);
    carried('key-1');
    carried('key-2');
    const said: unknown[] = [];
    expect(sayCarriedOverPrograms(db, (p) => said.push(p))).toBe(2);
    expect(said[0]).toMatchObject({ names: ['Nightly report', 'Program dk_ab'], total: 2 });
    // Setting one's reach clears its mark; the set left is new, so the notice is new.
    writeProgram(db, getProgram(db, 'owner', 'key-1')!, { reach: 'own' }, 'owner');
    expect(sayCarriedOverPrograms(db, (p) => said.push(p))).toBe(1);
    const [first, second] = said as { fingerprint: string; names: string[] }[];
    expect(second!.names).toEqual(['Program dk_ab']);
    expect(second!.fingerprint).not.toBe(first!.fingerprint);
    writeProgram(db, getProgram(db, 'owner', 'key-2')!, { reach: 'all' }, 'owner');
    expect(sayCarriedOverPrograms(db, (p) => said.push(p))).toBe(0);
    expect(said).toHaveLength(2);
  });
});

describe('the notice’s words', () => {
  const entry = notificationEntry('program.carried_over');
  it('names the programs, keeps to the spec’s line, and never leaves the app', () => {
    expect(entry.title({ names: ['Nightly report'], total: 1, fingerprint: 'f' })).toBe(
      'Nightly report reaches all chats'
    );
    expect(entry.title({ names: ['A', 'B', 'C'], total: 5, fingerprint: 'f' })).toBe(
      'A, B, C and 2 more reach all chats'
    );
    expect(entry.title({ names: ['Bad‮name'], total: 1, fingerprint: 'f' })).toBe(
      'Bad?name reaches all chats'
    );
    expect(entry.body?.({ names: [], total: 0, fingerprint: 'f' })).toBe(
      'These programs run at the lowest level and reach all chats. Change them in Settings.'
    );
    expect(resolvePerKind(entry.relay, { names: [], total: 0, fingerprint: 'f' })).toBe('never');
  });
});
