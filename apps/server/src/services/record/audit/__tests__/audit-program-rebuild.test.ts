/**
 * The audit log's rebuild for the `program` actor (DOR-5313, migration
 * `dor5313_audit_program_actor`) keeps every row, every hash and every
 * trigger. The log is append-only and hash-chained, so this is the riskiest
 * change in the series and is proved on its own, on a real database that holds
 * rows written before it: the chain still verifies across the migration, both
 * append-only triggers and the chain trigger are back exactly as written once
 * (`AUDIT_EVENTS_TRIGGERS`), and a program row's hash covers the new column.
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { AUDIT_EVENTS_TRIGGERS, createDb, runMigrations, type Db } from '@dorkos/db';
import { hashInput } from '../audit-append.js';
import { AuditLog, GENESIS_HASH, computeAuditHash } from '../audit-log.js';
import { canonicalJson } from '../canonical-json.js';

const MIGRATIONS = fileURLToPath(
  new URL('../../../../../../../packages/db/drizzle/', import.meta.url)
);

/** The journal index of the rebuild. */
const REBUILD_IDX = 226;

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** Run the migrations up to and including one journal index on `db`. */
function migrateThrough(db: Db, lastIdx: number): void {
  const directory = mkdtempSync(join(tmpdir(), 'audit-program-rebuild-'));
  directories.push(directory);
  mkdirSync(join(directory, 'meta'));
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8'));
  journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= lastIdx);
  for (const entry of journal.entries as { tag: string }[]) {
    copyFileSync(join(MIGRATIONS, `${entry.tag}.sql`), join(directory, `${entry.tag}.sql`));
  }
  writeFileSync(join(directory, 'meta/_journal.json'), JSON.stringify(journal));
  migrate(db, { migrationsFolder: directory });
}

/** The columns a row was hashed over before the rebuild, in the order `hashInput` names them. */
const OLD_COLUMNS = [
  'seq',
  'id',
  'at',
  'space_id',
  'actor_id',
  'actor_kind',
  'actor_name',
  'on_behalf_of',
  'credential',
  'source',
  'session_id',
  'action',
  'operation',
  'target_type',
  'target_id',
  'target_name',
  'container_id',
  'outcome',
  'error',
  'change',
  'reason',
  'links',
  'summary',
  'visibility',
  'participants',
  'prev_hash',
] as const;

type OldRow = Record<(typeof OLD_COLUMNS)[number], string | number | null>;

/**
 * Write rows as the log wrote them before the rebuild: each hashed with the
 * contract as it stood then, over the old columns only, written out here
 * rather than borrowed from the code under test.
 */
function writeOldRows(db: Db, count: number): void {
  let prevHash = GENESIS_HASH;
  const insert = db.$client.prepare(
    `INSERT INTO audit_events (${OLD_COLUMNS.join(', ')}, hash)
     VALUES (${OLD_COLUMNS.map(() => '?').join(', ')}, ?)`
  );
  const kinds = ['person', 'agent', 'system', 'external'] as const;
  for (let seq = 1; seq <= count; seq += 1) {
    const row: OldRow = {
      seq,
      id: `01J00000000000000000000${String(seq).padStart(3, '0')}`,
      at: `2026-11-0${seq}T10:00:00.000Z`,
      space_id: null,
      actor_id: `account-${seq}`,
      actor_kind: kinds[(seq - 1) % kinds.length]!,
      actor_name: `Someone ${seq}`,
      on_behalf_of: null,
      credential: seq % 2 === 0 ? canonicalJson({ kind: 'api-key', idHash: 'abc123def456' }) : null,
      source: canonicalJson({ surface: 'http' }),
      session_id: null,
      action: 'config.changed',
      operation: 'modify',
      target_type: 'config',
      target_id: 'ui.theme',
      target_name: null,
      container_id: null,
      outcome: 'ok',
      error: null,
      change: null,
      reason: null,
      links: null,
      summary: `Changed a setting (${seq})`,
      visibility: 'space',
      participants: null,
      prev_hash: prevHash,
    };
    const hash = createHash('sha256')
      .update(prevHash + canonicalJson(row), 'utf8')
      .digest('hex');
    insert.run(...OLD_COLUMNS.map((column) => row[column]), hash);
    prevHash = hash;
  }
}

describe('the audit log through the program-actor rebuild', () => {
  it('keeps every old row as it was, and the chain verifies across the migration', () => {
    const db = createDb(':memory:');
    migrateThrough(db, REBUILD_IDX - 1);
    writeOldRows(db, 6);
    const before = db.$client.prepare('SELECT * FROM audit_events ORDER BY seq').all();

    migrateThrough(db, REBUILD_IDX);

    const after = db.$client.prepare('SELECT * FROM audit_events ORDER BY seq').all() as Record<
      string,
      unknown
    >[];
    expect(after.map(({ actor_program_id: programId, ...rest }) => [programId, rest])).toEqual(
      before.map((row) => [null, row])
    );
    // The log reads the table as this code knows it, so the later migrations run first.
    runMigrations(db);
    expect(new AuditLog(db).verify()).toMatchObject({ ok: true, checked: 6, lastSeq: 6 });
  });

  it('extends the old chain with a program row whose hash covers its key id', () => {
    const db = createDb(':memory:');
    migrateThrough(db, REBUILD_IDX - 1);
    writeOldRows(db, 2);
    migrateThrough(db, REBUILD_IDX);
    runMigrations(db);
    const log = new AuditLog(db);

    const event = log.record({
      actor: { accountId: 'owner-1', kind: 'program', name: 'Nightly report', programId: 'key-1' },
      source: { surface: 'http' },
      action: 'config.changed',
      operation: 'modify',
      outcome: 'ok',
      summary: 'Changed a setting',
    });
    expect(event?.actor).toEqual({
      accountId: 'owner-1',
      kind: 'program',
      name: 'Nightly report',
      programId: 'key-1',
    });
    expect(log.verify()).toMatchObject({ ok: true, checked: 3 });

    const stored = db.$client.prepare('SELECT * FROM audit_events WHERE seq = 3').get() as Record<
      string,
      string | number | null
    >;
    expect(stored.actor_program_id).toBe('key-1');
    // The column is in the hash: the same row without it hashes differently.
    const asStored = {
      seq: 3,
      id: stored.id,
      at: stored.at,
      spaceId: null,
      actorId: 'owner-1',
      actorKind: 'program',
      actorName: 'Nightly report',
      actorProgramId: 'key-1',
      onBehalfOf: null,
      credential: null,
      source: stored.source,
      sessionId: null,
      action: 'config.changed',
      operation: 'modify',
      targetType: null,
      targetId: null,
      targetName: null,
      containerId: null,
      outcome: 'ok',
      error: null,
      change: null,
      reason: null,
      links: null,
      summary: 'Changed a setting',
      visibility: 'space',
      participants: null,
      member: null,
      prevHash: stored.prev_hash,
    } as Parameters<typeof computeAuditHash>[0];
    expect(hashInput(asStored)).toHaveProperty('actor_program_id', 'key-1');
    expect(computeAuditHash(asStored)).toBe(stored.hash);
    expect(computeAuditHash({ ...asStored, actorProgramId: 'key-2' })).not.toBe(stored.hash);
  });

  it('a program row and a marked row both verify after all three migrations', () => {
    // Purpose: fails if the member column (spec `member-checks` §7.2, the migration after
    // this rebuild) broke a row written before it, or keyed either late column when unset.
    const db = createDb(':memory:');
    migrateThrough(db, REBUILD_IDX - 1);
    writeOldRows(db, 2);
    migrateThrough(db, REBUILD_IDX);
    runMigrations(db);
    const log = new AuditLog(db);
    const program = {
      actor: { accountId: 'owner-1', kind: 'program', name: 'Nightly report', programId: 'key-1' },
      source: { surface: 'http' },
      action: 'config.changed',
      operation: 'modify',
      outcome: 'ok',
      summary: 'Changed a setting',
    } as const;
    expect(log.record(program)?.actor).toMatchObject({ programId: 'key-1' });
    const marked = log.record({
      ...program,
      actor: { accountId: 'owner-1', kind: 'person', name: 'Owner' },
      member: 'outside',
    });
    const both = log.record({ ...program, member: 'outside' });
    expect([marked?.member, both?.member]).toEqual(['outside', 'outside']);
    expect(log.verify()).toMatchObject({ ok: true, checked: 5, lastSeq: 5 });

    const keys = (
      db.$client.prepare('SELECT * FROM audit_events ORDER BY seq').all() as {
        actor_program_id: string | null;
        member: string | null;
      }[]
    ).map((row) => [row.actor_program_id, row.member]);
    expect(keys).toEqual([
      [null, null],
      [null, null],
      ['key-1', null],
      [null, 'outside'],
      ['key-1', 'outside'],
    ]);
  });

  it('refuses a program row with no key id, and a key id on any other actor', () => {
    const db = createDb(':memory:');
    runMigrations(db);
    const insert = (kind: string, programId: string | null) =>
      db.$client
        .prepare(
          `INSERT INTO audit_events (seq, id, at, actor_id, actor_kind, actor_name, actor_program_id,
             source, action, operation, outcome, summary, visibility, prev_hash, hash)
           VALUES (1, 'a', 'now', 'owner-1', ?, 'n', ?, '{}', 'x.y', 'modify', 'ok', 's', 'space', ?, 'h')`
        )
        .run(kind, programId, GENESIS_HASH);
    expect(() => insert('program', null)).toThrow(/CHECK constraint failed/);
    expect(() => insert('person', 'key-1')).toThrow(/CHECK constraint failed/);
    expect(() => insert('program', 'key-1')).not.toThrow();
  });

  it('has the three triggers, as written once, after all migrations', () => {
    const db = createDb(':memory:');
    runMigrations(db);
    const stored = db.$client
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'audit_events'")
      .all() as { sql: string }[];
    expect(stored.map((row) => `${row.sql};`).sort()).toEqual([...AUDIT_EVENTS_TRIGGERS].sort());
  });

  it('refuses UPDATE and DELETE after the rebuild', () => {
    const db = createDb(':memory:');
    migrateThrough(db, REBUILD_IDX - 1);
    writeOldRows(db, 1);
    migrateThrough(db, REBUILD_IDX);
    expect(() => db.$client.prepare("UPDATE audit_events SET summary = 'rewritten'").run()).toThrow(
      /audit events are append-only/
    );
    expect(() => db.$client.prepare('DELETE FROM audit_events').run()).toThrow(
      /audit events are append-only/
    );
  });

  it('ends every migration that makes the table with all three triggers, copied exactly', () => {
    const makers = readdirSync(MIGRATIONS)
      .filter((name) => name.endsWith('.sql'))
      .filter((name) =>
        /CREATE TABLE `(__new_)?audit_events`/.test(readFileSync(join(MIGRATIONS, name), 'utf8'))
      );
    expect(makers.length).toBeGreaterThanOrEqual(2);
    for (const name of makers) {
      const sql = readFileSync(join(MIGRATIONS, name), 'utf8');
      for (const trigger of AUDIT_EVENTS_TRIGGERS) expect(sql, name).toContain(trigger);
    }
  });
});
