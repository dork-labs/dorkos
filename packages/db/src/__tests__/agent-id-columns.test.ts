/**
 * The census of columns that can hold an agent id (DOR-5604), and the move of
 * one agent's rows to its folded id.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AGENT_ID_KEPT,
  AGENT_ID_MOVED_BY_SERVER,
  AGENT_ID_REKEY,
  createDb,
  rekeyAgentRows,
  runMigrations,
  type Db,
} from '../index.js';

/**
 * A column whose name says it may hold an agent id: anything naming an agent,
 * and the names the operator's own database was seen to hold agent ids under.
 * Paths and names are never ids.
 */
const MAY_HOLD_AGENT_ID =
  /agent|^(actor_id|subject_id|requester_id|resource_id|reports_to|created_by|to_account|to_account_id|owner_account|owner_account_id|launched_by|assigned_by|added_by|paused_by|sender|sender_id|endpoint_hash|subject)$|manifest_id$/;
const NOT_AN_ID = /_path$|_name$/;

const OLD = 'support-bot';
const NEW = '0000000000ABCDEFGHJKMNPQRS';

let db: Db;

beforeEach(() => {
  db = createDb(':memory:');
  runMigrations(db);
});

afterEach(() => {
  db.$client.close();
});

function columnsOf(table: string): string[] {
  return (db.$client.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map(
    (row) => row.name
  );
}

function allColumns(): string[] {
  const tables = db.$client
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%'"
    )
    .all() as { name: string }[];
  return tables.flatMap(({ name }) => columnsOf(name).map((column) => `${name}.${column}`));
}

const classified = new Set([
  ...AGENT_ID_REKEY.flatMap(({ table, columns }) => columns.map((c) => `${table}.${c.column}`)),
  ...AGENT_ID_KEPT.map(({ table, column }) => `${table}.${column}`),
  ...AGENT_ID_MOVED_BY_SERVER.map(({ table, column }) => `${table}.${column}`),
]);

describe('the census of agent id columns', () => {
  it('classifies every column whose name says it may hold an agent id', () => {
    const unclassified = allColumns().filter((qualified) => {
      const column = qualified.slice(qualified.indexOf('.') + 1);
      return (
        MAY_HOLD_AGENT_ID.test(column) && !NOT_AN_ID.test(column) && !classified.has(qualified)
      );
    });
    expect(unclassified).toEqual([]);
  });

  it('names only columns that exist', () => {
    const existing = new Set(allColumns());
    expect([...classified].filter((qualified) => !existing.has(qualified))).toEqual([]);
  });

  it('moves each column at most once', () => {
    const rekeyed = AGENT_ID_REKEY.flatMap(({ table, columns }) =>
      columns.map((c) => `${table}.${c.column}`)
    );
    expect(new Set(rekeyed).size).toBe(rekeyed.length);
    expect(
      rekeyed.filter((q) => AGENT_ID_KEPT.some((k) => `${k.table}.${k.column}` === q))
    ).toEqual([]);
  });
});

describe('rekeyAgentRows', () => {
  const insertAgent = (id: string, path: string, extra: Record<string, string> = {}) => {
    const row = {
      id,
      name: id,
      runtime: 'claude-code',
      project_path: path,
      registered_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
      ...extra,
    };
    const keys = Object.keys(row);
    db.$client
      .prepare(
        `INSERT INTO agents (${keys.join(', ')}) VALUES (${keys.map((k) => `@${k}`).join(', ')})`
      )
      .run(row);
  };

  it('moves the agent, the rows that name it, and nothing else', () => {
    insertAgent(OLD, '/made/up/support');
    insertAgent('01JQXYZOTHERAGENTXXXXXXXXX', '/made/up/other', { reports_to: OLD });
    insertAgent('01JQXYZTHIRDAGENTXXXXXXXXX', '/made/up/third', { reports_to: 'support-bot-2' });

    const moved = rekeyAgentRows(db.$client, OLD, NEW);

    const ids = db.$client.prepare('SELECT id, reports_to FROM agents ORDER BY project_path').all();
    expect(ids).toEqual([
      { id: '01JQXYZOTHERAGENTXXXXXXXXX', reports_to: NEW },
      { id: NEW, reports_to: null },
      { id: '01JQXYZTHIRDAGENTXXXXXXXXX', reports_to: 'support-bot-2' },
    ]);
    expect(moved).toEqual({ agents: 2 });
  });

  it('moves only the last token of a Relay subject', () => {
    const insert = db.$client.prepare(
      `INSERT INTO relay_index (id, subject, endpoint_hash, status, created_at, expires_at)
       VALUES (@id, @subject, @subject, 'pending', '2026-12-01T00:00:00Z', NULL)`
    );
    insert.run({ id: 'm1', subject: `relay.agent.helpers.${OLD}` });
    insert.run({ id: 'm2', subject: `relay.agent.helpers.not-${OLD}` });
    insert.run({ id: 'm3', subject: `relay.human.console.${OLD}` });

    rekeyAgentRows(db.$client, OLD, NEW);

    expect(
      db.$client.prepare('SELECT id, subject, endpoint_hash FROM relay_index ORDER BY id').all()
    ).toEqual([
      {
        id: 'm1',
        subject: `relay.agent.helpers.${NEW}`,
        endpoint_hash: `relay.agent.helpers.${NEW}`,
      },
      {
        id: 'm2',
        subject: `relay.agent.helpers.not-${OLD}`,
        endpoint_hash: `relay.agent.helpers.not-${OLD}`,
      },
      {
        id: 'm3',
        subject: `relay.human.console.${OLD}`,
        endpoint_hash: `relay.human.console.${OLD}`,
      },
    ]);
  });

  it('moves an agentId field deep inside a JSON column, and leaves a name equal to it alone', () => {
    db.$client
      .prepare(
        `INSERT INTO activity_events (id, occurred_at, actor_type, actor_label, category, event_type, summary, metadata, created_at)
         VALUES ('a1', '2026-12-01T00:00:00Z', 'user', 'A person', 'permissions', 'permissions.changed', 'Changed it', @metadata, '2026-12-01T00:00:00Z')`
      )
      .run({
        metadata: JSON.stringify({
          changes: [{ target: { agentId: OLD, agentName: OLD, note: `not ${OLD}` } }],
        }),
      });

    rekeyAgentRows(db.$client, OLD, NEW);

    const row = db.$client.prepare('SELECT metadata FROM activity_events').get() as {
      metadata: string;
    };
    expect(JSON.parse(row.metadata)).toEqual({
      changes: [{ target: { agentId: NEW, agentName: OLD, note: `not ${OLD}` } }],
    });
  });
});
