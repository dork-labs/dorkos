/**
 * What boot does for programs (DOR-5313): it learns which key is the command
 * line's own from `<dork home>/api-key`, sweeps rows whose key is gone, and
 * raises or closes the owner's one carried-over notice. And the store's write,
 * which changes only what it is asked to. On a real database with real
 * migrations.
 */
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultKeyHasher } from '@better-auth/api-key';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { apikey, createDb, programCallers, runMigrations, type Db } from '@dorkos/db';
import { programLevelName } from '@dorkos/shared/program-schemas';

import { syncCarriedOverNotice, type CarriedOverNotice } from '../carried-over-notice.js';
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

  it('answers the last id while it reads a changed file, never none', async () => {
    await key('key-a', 'bearer-a');
    await key('key-b', 'bearer-b-longer');
    writeFileSync(path.join(home, 'api-key'), 'bearer-a');
    const saved = createSavedKeyRef(db, home);
    expect(await saved.id()).toBe('key-a');
    writeFileSync(path.join(home, 'api-key'), 'bearer-b-longer');
    const reading = saved.id();
    expect(saved.idNow()).toBe('key-a');
    expect(await reading).toBe('key-b');
  });

  it('keeps the newest file when two reads overlap', async () => {
    await key('key-a', 'bearer-a');
    await key('key-b', 'bearer-bb');
    await key('key-c', 'bearer-ccc');
    writeFileSync(path.join(home, 'api-key'), 'bearer-a');
    const saved = createSavedKeyRef(db, home);
    expect(await saved.id()).toBe('key-a');
    writeFileSync(path.join(home, 'api-key'), 'bearer-bb');
    const first = saved.id();
    writeFileSync(path.join(home, 'api-key'), 'bearer-ccc');
    const second = saved.id();
    // The earlier caller waits for the newest read, never its own older one.
    expect(await Promise.all([first, second])).toEqual(['key-c', 'key-c']);
    expect(saved.idNow()).toBe('key-c');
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

describe('a program’s write', () => {
  it('changes only the fields it names, so a rename never undoes a lowering', async () => {
    await key('key-1', 'one', 'Nightly report');
    carried('key-1');
    const level = { asks: 'when-risky', reach: 'edit' } as const;
    writeProgram(db, 'key-1', { level, wordsTrusted: true }, 'owner');
    // A lowering, then a rename made from a read taken before it.
    writeProgram(db, 'key-1', { level: null }, 'owner');
    writeProgram(db, 'key-1', { name: 'Nightly sales' }, 'owner');
    expect(getProgram(db, 'owner', 'key-1')).toMatchObject({
      name: 'Nightly sales',
      level: null,
      wordsTrusted: true,
      reach: 'all',
      carriedOver: true,
    });
    // Setting the reach, even to the same one, is a choice: the mark goes.
    writeProgram(db, 'key-1', { reach: 'all' }, 'owner');
    expect(getProgram(db, 'owner', 'key-1')).toMatchObject({ reach: 'all', carriedOver: false });
  });

  it('reads a carried-over key, and a stored level that is not one of the four, as Read only', async () => {
    await key('key-c', 'carried');
    carried('key-c');
    expect(programLevelName(getProgram(db, 'owner', 'key-c')!.level)).toBe('Read only');
    db.update(programCallers)
      .set({ levelJson: JSON.stringify({ asks: 'never', reach: 'edit' }) })
      .run();
    expect(getProgram(db, 'owner', 'key-c')!.level).toBeNull();
  });
});

describe('the owner’s carried-over notice', () => {
  /** The Inbox's half, recording what was raised and closed and which one is open. */
  function inbox(openAtStart?: string) {
    const raised: CarriedOverNotice[] = [];
    const resolved: CarriedOverNotice[] = [];
    let open = openAtStart;
    const port = {
      raise: (notice: CarriedOverNotice) => void (raised.push(notice), (open = notice.since)),
      resolve: (notice: CarriedOverNotice) => void (resolved.push(notice), (open = undefined)),
      openSince: () => open,
    };
    return { port, raised, resolved };
  }

  it('is raised at boot with carried-over keys, by name, oldest first', async () => {
    await key('key-1', 'one', 'Nightly report', 1);
    await key('key-2', 'two', null, 2);
    carried('key-1');
    carried('key-2');
    const { port, raised } = inbox();
    expect(syncCarriedOverNotice(db, 'owner', port)).toBe('raised');
    expect(raised).toEqual([
      expect.objectContaining({ names: ['Nightly report', 'Program dk_ab'], total: 2 }),
    ]);
  });

  it('is never raised with none carried over, and never a second time while one is open', async () => {
    await key('key-1', 'one');
    const none = inbox();
    expect(syncCarriedOverNotice(db, 'owner', none.port)).toBe('unchanged');
    expect(none.raised).toEqual([]);
    carried('key-1');
    // One a restart left open stands; a second sync raises nothing either.
    const left = inbox('2026-11-28T00:00:00.000Z');
    expect(syncCarriedOverNotice(db, 'owner', left.port)).toBe('unchanged');
    expect(syncCarriedOverNotice(db, 'owner', left.port)).toBe('unchanged');
    expect(left.raised).toEqual([]);
  });

  it('names only the owner’s keys, and none with no owner', async () => {
    const when = new Date(Date.UTC(2026, 10, 1));
    db.insert(apikey)
      .values({
        id: 'key-theirs',
        name: 'Theirs',
        start: 'dk_ab',
        referenceId: 'someone-else',
        key: await defaultKeyHasher('theirs'),
        createdAt: when,
        updatedAt: when,
      })
      .run();
    carried('key-theirs');
    expect(syncCarriedOverNotice(db, 'owner', inbox().port)).toBe('unchanged');
    expect(syncCarriedOverNotice(db, undefined, inbox().port)).toBe('unchanged');
  });

  it('closes once the last key’s reach is set, and stays closed', async () => {
    await key('key-1', 'one', 'Nightly report', 1);
    await key('key-2', 'two', 'Old sync', 2);
    carried('key-1');
    carried('key-2');
    const { port, raised, resolved } = inbox();
    syncCarriedOverNotice(db, 'owner', port);
    writeProgram(db, 'key-1', { reach: 'own' }, 'owner');
    expect(syncCarriedOverNotice(db, 'owner', port)).toBe('unchanged');
    // A level alone is not the reach: the notice stands (§8.5, "set its reach").
    writeProgram(db, 'key-2', { level: { asks: 'always', reach: 'edit' } }, 'owner');
    expect(syncCarriedOverNotice(db, 'owner', port)).toBe('unchanged');
    writeProgram(db, 'key-2', { reach: 'all' }, 'owner');
    expect(syncCarriedOverNotice(db, 'owner', port)).toBe('resolved');
    expect(resolved).toEqual([expect.objectContaining({ since: raised[0]!.since })]);
    expect(resolved[0]!.clearedAt).toBeDefined();
    expect(syncCarriedOverNotice(db, 'owner', port)).toBe('unchanged');
    expect(raised).toHaveLength(1);
  });
});
