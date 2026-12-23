/**
 * The upgrade that adds `flagged_origin` (fewer asks §7.1): a schedule a marked turn wrote before `flagged_origin`
 * existed is flagged only where the database holds evidence a marked turn or an agent wrote or
 * approved it (Security's ruling). A person's approval, an unknown approver, or nothing stays NULL.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../index.js';

const migrations = fileURLToPath(new URL('../../drizzle/', import.meta.url));

/** This migration's journal index, found by its name, so a renumber keeps the test true. */
const MIGRATION_IDX = (
  JSON.parse(readFileSync(join(migrations, 'meta/_journal.json'), 'utf8')) as {
    entries: { idx: number; tag: string }[];
  }
).entries.find((entry) => entry.tag.endsWith('_fewer_asks_switch_reads_and_flagged_origin'))!.idx;

describe('schedule flagged origin migration', () => {
  let directory: string;
  let db: ReturnType<typeof createDb>;

  /** Migrate up to and including one journal index, no further. */
  function migrateThrough(lastIdx: number) {
    const journal = JSON.parse(readFileSync(join(migrations, 'meta/_journal.json'), 'utf8'));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= lastIdx);
    for (const entry of journal.entries)
      copyFileSync(join(migrations, `${entry.tag}.sql`), join(directory, `${entry.tag}.sql`));
    writeFileSync(join(directory, 'meta/_journal.json'), JSON.stringify(journal));
    migrate(db, { migrationsFolder: directory });
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'flagged-origin-'));
    mkdirSync(join(directory, 'meta'));
    db = createDb(':memory:');
    migrateThrough(MIGRATION_IDX - 1);
  });

  afterEach(() => {
    db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  });

  /** An existing schedule row, with only the given columns set beside the required ones. */
  function schedule(id: string, set: Record<string, string | null> = {}) {
    const columns = db.$client.prepare('PRAGMA table_info(pulse_schedules)').all() as {
      name: string;
      notnull: number;
      dflt_value: unknown;
    }[];
    const required = columns
      .filter((c) => c.notnull === 1 && c.dflt_value === null && c.name !== 'id')
      .map((c) => c.name)
      .filter((name) => !(name in set));
    const names = ['id', ...Object.keys(set), ...required];
    const values = [id, ...Object.values(set), ...required.map(() => 'x')];
    db.$client
      .prepare(
        `INSERT INTO pulse_schedules (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
      )
      .run(...values);
  }

  function flaggedOf(id: string) {
    return (
      db.$client
        .prepare('SELECT flagged_origin AS f FROM pulse_schedules WHERE id = ?')
        .get(id) as {
        f: number | null;
      }
    ).f;
  }

  it('flags only a schedule with evidence a marked turn or an agent wrote or approved it', () => {
    schedule('parked-marked', { origin_marks: JSON.stringify({ outsider: true }) });
    schedule('outsider-writer', {
      cross_agent_writer: JSON.stringify({ agentPath: '/agents/a', marks: { outsider: true } }),
    });
    schedule('agent-approved', {
      agent_approval_key: 'k',
      approved_by: JSON.stringify({ kind: 'agent', agentPath: '/agents/a', name: null }),
      approved_via: 'agent_tool',
    });
    schedule('trusted-agent-approved', {
      approved_by: JSON.stringify({ kind: 'policy' }),
      approved_via: 'trusted_agent',
    });
    schedule('person-approved', {
      approved_by: JSON.stringify({ kind: 'person', userId: null, name: null }),
      approved_via: 'inbox',
    });
    schedule('approver-unknown', { approved_via: 'unknown' });
    schedule('clean-writer', {
      cross_agent_writer: JSON.stringify({ agentPath: '/agents/a', marks: {} }),
    });
    schedule('unreadable-writer', { cross_agent_writer: '{not json' });
    schedule('untouched');

    migrateThrough(MIGRATION_IDX);

    expect(flaggedOf('parked-marked')).toBe(1);
    expect(flaggedOf('outsider-writer')).toBe(1);
    expect(flaggedOf('agent-approved')).toBe(1);
    expect(flaggedOf('trusted-agent-approved')).toBeNull();
    expect(flaggedOf('person-approved')).toBeNull();
    expect(flaggedOf('approver-unknown')).toBeNull();
    expect(flaggedOf('clean-writer')).toBeNull();
    expect(flaggedOf('unreadable-writer')).toBeNull();
    expect(flaggedOf('untouched')).toBeNull();
  });
});
