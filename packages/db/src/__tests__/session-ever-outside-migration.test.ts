/**
 * The `session_ever_outside` migration: one row per id a chat answers to, holding every source the
 * chat ever took outside words from. A second row for one id must be impossible. And the room post
 * column beside it: a post written before it holds NULL, which reads as nothing kept.
 */
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it } from 'vitest';
import { createDb } from '../index.js';

it('makes session_ever_outside: every column required, one row per id', () => {
  const db = createDb(':memory:');
  migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle/', import.meta.url)) });
  const columns = db.$client.prepare('PRAGMA table_info(session_ever_outside)').all() as {
    name: string;
    notnull: number;
    pk: number;
  }[];
  expect(columns.map(({ name, notnull, pk }) => ({ name, notnull, pk }))).toEqual([
    { name: 'session_id', notnull: 1, pk: 1 },
    { name: 'sources', notnull: 1, pk: 0 },
    { name: 'noted_at', notnull: 1, pk: 0 },
  ]);
  const insert = db.$client.prepare(
    'INSERT INTO session_ever_outside (session_id, sources, noted_at) VALUES (?, ?, ?)'
  );
  insert.run('chat-made-up', '[]', '2026-12-29T00:00:00.000Z');
  expect(() => insert.run('chat-made-up', '[]', '2026-12-29T00:00:01.000Z')).toThrow(/UNIQUE/);
});

it('adds room_entries.writer_ever_outside: optional, with no default', () => {
  const db = createDb(':memory:');
  migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle/', import.meta.url)) });
  const columns = db.$client.prepare('PRAGMA table_info(room_entries)').all() as {
    name: string;
    notnull: number;
    dflt_value: unknown;
  }[];
  expect(columns.find(({ name }) => name === 'writer_ever_outside')).toMatchObject({
    notnull: 0,
    dflt_value: null,
  });
});
