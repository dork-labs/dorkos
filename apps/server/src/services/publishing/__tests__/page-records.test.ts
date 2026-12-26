/**
 * The app's page records on disk (spec `publish-and-share` §4.2): a file that
 * cannot be read as the store's own is kept aside whole, never written over as
 * if it were empty; one that cannot be read at all refuses; and writes made at
 * once all land. Real files in a temp folder; made-up pages.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPageRecordStore, type SavedVersion } from '../page-records.js';

const AT = new Date('2026-12-09T10:00:00.000Z');
const ASIDE = 'pages.json.corrupt-2026-12-09T10-00-00-000Z';

let home: string;
let folder: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'dorkos-page-records-'));
  folder = path.join(home, 'publishing');
  await mkdir(folder, { recursive: true });
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

/** One version of a made-up page. */
function saved(version: number, deleted: number[] = []): SavedVersion {
  return {
    source: { kind: 'web_files', path: 'deck', agentId: '01KJ5Z8Y3M2N4P6Q8R0S2T4V6W' },
    version,
    provenance: { savedBy: null, chat: null, readOutsideWords: false, at: AT.toISOString() },
    deleted,
  };
}

describe('a pages.json the store cannot read as its own', () => {
  it.each([
    ['not JSON', '{ "pages": { "pg_1": '],
    ['JSON of another shape', JSON.stringify({ pages: { pg_1: { source: 5, versions: {} } } })],
  ])('keeps the bad copy aside, whole, when it is %s, and starts fresh', async (_what, bad) => {
    await writeFile(path.join(folder, 'pages.json'), bad);
    const store = createPageRecordStore(home, () => AT);
    await store.saveVersion('pg_2', saved(1));
    expect(await readFile(path.join(folder, ASIDE), 'utf8')).toBe(bad);
    expect(Object.keys(await store.all())).toEqual(['pg_2']);
  });

  it('keeps it aside on a read, too, so the next write cannot overwrite it', async () => {
    await writeFile(path.join(folder, 'pages.json'), 'not json');
    const store = createPageRecordStore(home, () => AT);
    expect(await store.get('pg_1')).toBeUndefined();
    expect(await readdir(folder)).toEqual([ASIDE]);
  });

  it('refuses, and keeps the file, when it cannot be read at all', async () => {
    // A folder where the file should be: not "no records yet", so not taken as empty.
    await mkdir(path.join(folder, 'pages.json'));
    const store = createPageRecordStore(home, () => AT);
    await expect(store.get('pg_1')).rejects.toThrow();
    expect(await readdir(folder)).toEqual(['pages.json']);
  });

  it('reads no file as no records, and moves nothing aside', async () => {
    const store = createPageRecordStore(home, () => AT);
    expect(await store.all()).toEqual({});
    expect(await readdir(folder)).toEqual([]);
  });
});

describe('the room on a version', () => {
  it('is kept as written, absent or malformed, and sets no file aside', async () => {
    const store = createPageRecordStore(home, () => AT);
    const odd = saved(2);
    await store.saveVersion('pg_1', saved(1));
    await store.saveVersion('pg_1', { ...odd, provenance: { ...odd.provenance, room: 'odd' } });
    const versions = (await store.get('pg_1'))?.versions;
    expect(versions?.['1']).not.toHaveProperty('room');
    expect(versions?.['2']?.room).toBe('odd');
    expect(await readdir(folder)).toEqual(['pages.json']);
  });
});

describe('keeping a room worked out later', () => {
  const room = 'dork:room:room-launch';
  const stamped = (value: string | null): SavedVersion => {
    const version = saved(1);
    return { ...version, provenance: { ...version.provenance, room: value } };
  };

  it('stamps a version without one, and never changes a stamp, "none" included', async () => {
    const store = createPageRecordStore(home, () => AT);
    await store.saveVersion('pg_1', saved(1));
    await store.saveVersion('pg_2', stamped(null));
    await store.saveVersion('pg_3', stamped('dork:room:room-first'));
    const found = { version: '1', chat: null, room };
    await store.keepRooms({ pg_1: found, pg_2: found, pg_3: found });
    const all = await store.all();
    expect(['pg_1', 'pg_2', 'pg_3'].map((id) => all[id]?.versions['1']?.room)).toEqual([
      room,
      null,
      'dork:room:room-first',
    ]);
  });

  it('leaves a version that names another chat than the one looked up', async () => {
    const store = createPageRecordStore(home, () => AT);
    const other = saved(1);
    const provenance = { ...other.provenance, chat: 'dork:chat:chat-other' };
    await store.saveVersion('pg_1', { ...other, provenance });
    await store.keepRooms({ pg_1: { version: '1', chat: 'dork:chat:chat-looked-up', room } });
    expect((await store.get('pg_1'))?.versions['1']).not.toHaveProperty('room');
  });

  it('brings back no page or version that is gone, and writes nothing for one', async () => {
    const store = createPageRecordStore(home, () => AT);
    await store.keepRooms({ pg_gone: { version: '1', chat: null, room } });
    expect(await readdir(folder)).toEqual([]);
    await store.saveVersion('pg_1', saved(2));
    await store.keepRooms({ pg_1: { version: '1', chat: null, room } });
    expect(Object.keys((await store.get('pg_1'))?.versions ?? {})).toEqual(['2']);
  });
});

describe('writes made at once', () => {
  it('all land, each after the one before', async () => {
    const store = createPageRecordStore(home, () => AT);
    const ids = Array.from({ length: 12 }, (_, n) => `pg_${n}`);
    await Promise.all(ids.map((id) => store.saveVersion(id, saved(1))));
    expect(Object.keys(await store.all()).sort()).toEqual([...ids].sort());
  });

  it('drops the versions a commit deleted', async () => {
    const store = createPageRecordStore(home, () => AT);
    await store.saveVersion('pg_1', saved(1));
    await store.saveVersion('pg_1', saved(2));
    await store.saveVersion('pg_1', saved(3, [1, 2]));
    expect(Object.keys((await store.get('pg_1'))?.versions ?? {})).toEqual(['3']);
  });
});
