/**
 * The `session_own_room` migration (spec `fewer-asks` §8.2.1): one row per chat, keyed by the
 * chat's first id, naming the one room whose words it took, or `NULL` once it took any others.
 * A second row for the same chat must be impossible, so an update can only replace the answer.
 */
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { describe, expect, it } from 'vitest';
import { createDb } from '../index.js';

/** A database migrated to the newest migration. */
function migrated() {
  const db = createDb(':memory:');
  migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle/', import.meta.url)) });
  return db;
}

describe('the session_own_room migration', () => {
  it('makes the table with its three columns, the room nullable', () => {
    const db = migrated();
    const columns = db.$client.prepare('PRAGMA table_info(session_own_room)').all() as {
      name: string;
      notnull: number;
      pk: number;
    }[];
    expect(columns.map(({ name, notnull, pk }) => ({ name, notnull, pk }))).toEqual([
      { name: 'session_id', notnull: 1, pk: 1 },
      { name: 'room_id', notnull: 0, pk: 0 },
      { name: 'noted_at', notnull: 1, pk: 0 },
    ]);
  });

  it('keeps one row per chat: its key index refuses a second', () => {
    const db = migrated();
    const indexes = db.$client.prepare('PRAGMA index_list(session_own_room)').all() as {
      unique: number;
      origin: string;
    }[];
    expect(indexes).toEqual([expect.objectContaining({ unique: 1, origin: 'pk' })]);
    const insert = db.$client.prepare(
      'INSERT INTO session_own_room (session_id, room_id, noted_at) VALUES (?, ?, ?)'
    );
    insert.run('chat-made-up', 'room-one', '2026-12-22T00:00:00.000Z');
    expect(() => insert.run('chat-made-up', null, '2026-12-22T00:00:01.000Z')).toThrow(/UNIQUE/);
  });

  it('makes room_own_reply: one row per post, every column required', () => {
    const db = migrated();
    const columns = db.$client.prepare('PRAGMA table_info(room_own_reply)').all() as {
      name: string;
      notnull: number;
      pk: number;
    }[];
    expect(columns.map(({ name, notnull, pk }) => ({ name, notnull, pk }))).toEqual([
      { name: 'entry_id', notnull: 1, pk: 1 },
      { name: 'room_id', notnull: 1, pk: 0 },
      { name: 'session_id', notnull: 1, pk: 0 },
      { name: 'noted_at', notnull: 1, pk: 0 },
    ]);
    const insert = db.$client.prepare(
      'INSERT INTO room_own_reply (entry_id, room_id, session_id, noted_at) VALUES (?, ?, ?, ?)'
    );
    insert.run('post-made-up', 'room-one', 'chat-made-up', '2026-12-22T00:00:00.000Z');
    expect(() =>
      insert.run('post-made-up', 'room-two', 'chat-made-up', '2026-12-22T00:00:01.000Z')
    ).toThrow(/UNIQUE/);
  });
});
