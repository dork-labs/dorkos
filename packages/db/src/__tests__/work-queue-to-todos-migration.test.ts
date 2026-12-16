/**
 * DOR-5704 moves every waiting or running work-queue item into a to-do of its agent, in queue
 * order, before the item tables go (ADR 261214-165920). It fails closed: an item keeps who gave it
 * and its bounds and marks, and one whose author or level cannot be read becomes a marked to-do at
 * the stranger's bound. An old "off" carries over only where items will wait; the install stop
 * starts cleared, and what it held stays held; no daily cap setting remains.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../index.js';

const MIGRATIONS = fileURLToPath(new URL('../../drizzle/', import.meta.url));
const JOURNAL = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as {
  entries: { idx: number; tag: string }[];
};
/** Found by name, so a renumber before merge needs no edit here. */
const MIGRATION_IDX = JOURNAL.entries.find((entry) =>
  entry.tag.endsWith('_dor5704_queue_to_todos')
)!.idx;
const LONG_PROMPT = 'Read every file in the folder and write a summary. '.repeat(80);

describe('work-queue items move into to-dos (DOR-5704)', () => {
  let directory: string;
  let db: ReturnType<typeof createDb>;

  function migrateThrough(lastIdx: number): void {
    const journal = { ...JOURNAL, entries: JOURNAL.entries.filter((e) => e.idx <= lastIdx) };
    for (const entry of journal.entries) {
      copyFileSync(join(MIGRATIONS, `${entry.tag}.sql`), join(directory, `${entry.tag}.sql`));
    }
    writeFileSync(join(directory, 'meta/_journal.json'), JSON.stringify(journal));
    migrate(db, { migrationsFolder: directory });
  }

  function item(
    id: string,
    agent: string,
    position: number,
    fields: { state?: string; addedBy?: string; cwd?: string; prompt?: string; session?: string }
  ) {
    db.$client
      .prepare(
        `INSERT INTO agent_work_items (id, agent_id, position, title, prompt, cwd, state, added_by,
           created_at, session_id, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        agent,
        position,
        `Item ${id}`,
        fields.prompt ?? `Do ${id}.`,
        fields.cwd ?? null,
        fields.state ?? 'queued',
        fields.addedBy ?? 'agent',
        `2026-12-01T10:00:${String(position).padStart(2, '0')}.000Z`,
        fields.session ?? null,
        fields.session ? '2026-12-02T10:00:00.000Z' : null
      );
  }

  function authority(itemId: string, author: string | null, requested: string, first?: string) {
    db.$client
      .prepare(
        `INSERT INTO work_queue_item_authority (item_id, author_agent_id, requested_level, first_run_level)
         VALUES (?, ?, ?, ?)`
      )
      .run(itemId, author, requested, first ?? null);
  }

  function todo(id: string) {
    return db.$client.prepare('SELECT * FROM todos WHERE id = ?').get(`wq-${id}`) as
      Record<string, unknown> | undefined;
  }

  function turnOf(id: string) {
    return db.$client
      .prepare('SELECT status, charged_to, session_id FROM todo_turns WHERE todo_id = ?')
      .get(`wq-${id}`);
  }

  function enabled(agent: string) {
    return db.$client
      .prepare('SELECT enabled FROM agent_work_queues WHERE agent_id = ?')
      .get(agent);
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'work-queue-to-todos-migration-'));
    mkdirSync(join(directory, 'meta'));
    db = createDb(':memory:');
    migrateThrough(MIGRATION_IDX - 1);
    const queue = db.$client.prepare(
      `INSERT INTO agent_work_queues (agent_id, enabled, target, daily_start_cap, daily_cap_ceiling, updated_at)
       VALUES (?, ?, ?, 5, 5, '2026-12-01T00:00:00.000Z')`
    );
    queue.run('agent-a', 1, 2);
    queue.run('agent-off-with-items', 0, 1);
    queue.run('agent-off-empty', 0, 3);
    queue.run('agent-off-own-only', 0, 1);
    // An unranked to-do the agent already had: every moved item sorts ahead of it.
    db.$client
      .prepare(
        `INSERT INTO todos (id, agent_id, what, state, created_at, assigned_by_kind, assigned_by,
           authority, authority_marks, chain_depth, chain_agents, title_from_source)
         VALUES ('native', 'agent-a', 'Native', 'open', '2026-11-01T00:00:00.000Z', 'person', 'owner',
           'person', '{}', 0, '[]', 0)`
      )
      .run();

    item('person', 'agent-a', 0, { addedBy: 'person', cwd: '/work/plan', prompt: LONG_PROMPT });
    item('marked', 'agent-a', 1, {});
    authority('marked', 'agent-b', '{"asks":"when-risky","reach":"workspace","outsider":true}');
    item('unknown', 'agent-a', 2, {});
    item('narrowed', 'agent-a', 3, {});
    authority(
      'narrowed',
      'agent-b',
      '{"asks":"never","reach":"everything"}',
      '{"asks":"always","reach":"read"}'
    );
    item('own', 'agent-a', 4, {});
    authority('own', 'agent-a', '{"asks":"never","reach":"everything"}');
    item('running', 'agent-a', 5, { state: 'running', addedBy: 'person', session: 'chat-1' });
    item('ended', 'agent-a', 6, { state: 'ended', addedBy: 'person' });
    item('malformed', 'agent-a', 7, {});
    authority('malformed', 'agent-b', '{"asks":"never"', 'not json');
    item('first-marked', 'agent-a', 8, {});
    authority(
      'first-marked',
      'agent-b',
      '{"asks":"never","reach":"everything"}',
      '{"asks":"never","reach":"everything","outsider":true}'
    );
    item('starting', 'agent-a', 9, { state: 'starting', addedBy: 'person' });
    item('waiting', 'agent-off-with-items', 0, { addedBy: 'person' });
    item('own-only', 'agent-off-own-only', 0, {});
    authority('own-only', 'agent-off-own-only', '{"asks":"never","reach":"everything"}');
    for (let i = 0; i < 30; i++) item(`many-${i}`, 'agent-many', i, { addedBy: 'person' });
  });

  afterEach(() => {
    if (db.$client.open) db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('moves each item into a to-do in queue order, ahead of unranked ones, its prompt and folder whole', () => {
    migrateThrough(MIGRATION_IDX);
    const order = (agent: string) =>
      (
        db.$client
          .prepare(`SELECT id FROM todos WHERE agent_id = ? ORDER BY coalesce(rank, char(65535))`)
          .all(agent) as { id: string }[]
      ).map((r) => r.id);
    const moved = ['person', 'marked', 'unknown', 'narrowed', 'own', 'running', 'malformed'];
    expect(order('agent-a')).toEqual([
      ...[...moved, 'first-marked', 'starting'].map((id) => `wq-${id}`),
      'native',
    ]);
    // Past 25 the first rank letter moves on, and the order holds.
    expect(order('agent-many')).toEqual(Array.from({ length: 30 }, (_, i) => `wq-many-${i}`));
    expect(todo('person')).toMatchObject({
      what: 'Item person',
      state: 'open',
      brief: LONG_PROMPT,
      folder: '/work/plan',
      assigned_by_kind: 'person',
      assigned_by: 'owner',
      authority: 'person',
      authority_marks: '{}',
      chain_depth: 0,
    });
    expect(todo('ended')).toBeUndefined();
  });

  it('keeps who gave each item and its bounds and marks, and fails closed on what it cannot read', () => {
    migrateThrough(MIGRATION_IDX);
    expect(todo('marked')).toMatchObject({
      assigned_by_kind: 'agent',
      assigned_by: 'agent-b',
      authority: '{"asks":"when-risky","reach":"workspace"}',
      authority_marks: '{"outsider":true}',
      // One hop in Security's loop guard, its author in the chain.
      chain_depth: 1,
      chain_agents: '["agent-b"]',
    });
    // No author or level, or a level that is not even JSON: a marked to-do at the stranger's bound.
    for (const id of ['unknown', 'malformed']) {
      expect(todo(id)).toMatchObject({
        authority: 'runtime-default',
        authority_marks: '{"outsider":true}',
      });
    }
    expect(todo('unknown')).toMatchObject({ assigned_by_kind: 'outsider', chain_depth: 0 });
    // The first run's narrower level holds, and a mark only the first run carried is kept.
    expect(todo('narrowed')).toMatchObject({ authority: '{"asks":"always","reach":"read"}' });
    expect(todo('first-marked')).toMatchObject({ authority_marks: '{"outsider":true}' });
    // An item an agent gave itself becomes its own to-do, at the level it was given.
    expect(todo('own')).toMatchObject({
      assigned_by_kind: 'agent',
      assigned_by: 'agent-a',
      authority: '{"asks":"never","reach":"everything"}',
      authority_marks: '{}',
    });
  });

  it('queues each waiting item for a slot, never one an agent gave itself or one caught mid-start', () => {
    migrateThrough(MIGRATION_IDX);
    expect(turnOf('person')).toEqual({ status: 'retry', charged_to: null, session_id: null });
    expect(turnOf('marked')).toEqual({ status: 'retry', charged_to: 'agent-b', session_id: null });
    expect(turnOf('unknown')).toEqual({
      status: 'retry',
      charged_to: 'outsider:work-queue-item',
      session_id: null,
    });
    expect(turnOf('running')).toEqual({
      status: 'started',
      charged_to: null,
      session_id: 'chat-1',
    });
    expect(turnOf('own')).toBeUndefined();
    // It may already have started: it stays open for a person to run again, never twice.
    expect(turnOf('starting')).toBeUndefined();
    expect(todo('starting')).toMatchObject({ state: 'open' });
  });

  it('carries "off" over only where items will wait, and drops the items and daily caps', () => {
    migrateThrough(MIGRATION_IDX);
    expect(
      db.$client
        .prepare('SELECT agent_id, enabled, target FROM agent_work_queues ORDER BY agent_id')
        .all()
    ).toEqual([
      { agent_id: 'agent-a', enabled: 1, target: 2 },
      { agent_id: 'agent-off-empty', enabled: 1, target: 3 },
      // Only its own item waited, and that never starts: it comes back on.
      { agent_id: 'agent-off-own-only', enabled: 1, target: 1 },
      { agent_id: 'agent-off-with-items', enabled: 0, target: 1 },
    ]);
    const columns = db.$client
      .prepare(`SELECT name FROM pragma_table_info('agent_work_queues')`)
      .all() as { name: string }[];
    expect(columns.map((c) => c.name)).toEqual(['agent_id', 'enabled', 'target', 'updated_at']);
    const tables = db.$client
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('agent_work_items', 'work_queue_item_authority')`
      )
      .all();
    expect(tables).toEqual([]);
  });

  it('clears the install stop, and keeps what it held held: each agent with waiting items goes off', () => {
    db.$client
      .prepare(
        `INSERT INTO work_queue_control (id, stopped, updated_at) VALUES (1, 1, '2026-12-01')`
      )
      .run();
    migrateThrough(MIGRATION_IDX);
    expect(db.$client.prepare('SELECT stopped FROM work_queue_control').get()).toEqual({
      stopped: 0,
    });
    expect(enabled('agent-a')).toEqual({ enabled: 0 });
    // An agent with no settings row before gets one, off.
    expect(enabled('agent-many')).toEqual({ enabled: 0 });
    expect(enabled('agent-off-empty')).toEqual({ enabled: 1 });
  });
});
