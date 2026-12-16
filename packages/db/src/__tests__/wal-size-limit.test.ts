import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '../index';

const directories: string[] = [];
const connections: { close(): void }[] = [];

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const LIMIT = 64 * 1024 * 1024;

/**
 * Purpose: the WAL file shrinks after a big write, instead of staying at its largest size forever
 * (it sat at 1.9 GB after one migration). It fails if `journal_size_limit` is dropped: the file
 * then keeps every byte of the big write after the checkpoint and the next small write.
 */
describe('createDb journal_size_limit', () => {
  it('trims the WAL file after a checkpoint that follows a large write', () => {
    const directory = mkdtempSync(join(tmpdir(), 'wal-size-limit-'));
    directories.push(directory);
    const file = join(directory, 'dork.db');
    const db = createDb(file);
    const raw = db.$client;
    connections.push(raw);
    expect(raw.pragma('journal_size_limit', { simple: true })).toBe(LIMIT);

    raw.exec('CREATE TABLE blobs (id INTEGER PRIMARY KEY, body BLOB NOT NULL)');
    // One transaction bigger than the limit, so the WAL file must grow past it.
    raw.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 96)
       INSERT INTO blobs (body) SELECT zeroblob(1024 * 1024) FROM n`
    );
    const grown = statSync(`${file}-wal`).size;
    expect(grown).toBeGreaterThan(LIMIT);

    raw.pragma('wal_checkpoint(PASSIVE)');
    // The next write starts the log over, and that is when SQLite trims the file.
    raw.prepare('INSERT INTO blobs (body) VALUES (?)').run(Buffer.from('small'));

    expect(statSync(`${file}-wal`).size).toBeLessThanOrEqual(LIMIT);
  });
});
