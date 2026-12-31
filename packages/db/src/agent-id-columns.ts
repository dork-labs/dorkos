/**
 * Every column of this database that can hold an agent id, and what happens to
 * it when an agent's id is folded (DOR-5604).
 *
 * An agent registered under an id that is not a ULID gets a folded one at boot
 * (`apps/server/src/startup/steps/boot-upgrades/fold-agent-ids.ts`). Its rows
 * move with it, in one transaction: {@link AGENT_ID_REKEY} lists each column
 * that is moved, {@link AGENT_ID_KEPT} each one that keeps the old id, with the
 * reason. A census test (`__tests__/agent-id-columns.test.ts`) fails when a
 * column whose name says it may hold an agent id is in neither list, so a new
 * table cannot be left behind.
 *
 * What is not a column: an agent's folder and its files are named by its slug
 * and found by path, so they do not move. What names it by id outside the
 * database (its Relay mailbox and access rules, its MCP sign-ins, the
 * permission records, the `config.json` keys) is moved on disk by the boot
 * step's second half (`startup/steps/boot-upgrades/agent-id-fold/stores.ts`),
 * which has a census of its own. That half finds each fold in the audit entry
 * the first half writes, so it needs no install id (DOR-5632).
 *
 * @module db/agent-id-columns
 */
import type Database from 'better-sqlite3';

/** One column that is moved to the new id. */
export interface AgentIdColumn {
  readonly column: string;
  /**
   * SQL over the same row that must hold for the value to be an agent id, for
   * a column that holds other kinds of id too. Constant text only.
   */
  readonly when?: string;
  /** How the id is written in the value. Default `exact`. */
  readonly form?: 'exact' | 'agent-prefixed' | 'relay-subject' | 'json-array' | 'json-agent-id';
}

/** A table and its columns that are moved together, in one statement. */
export interface AgentIdTable {
  readonly table: string;
  readonly columns: readonly AgentIdColumn[];
}

/** A column that may hold an agent id and keeps the old one, and why. */
export interface KeptAgentIdColumn {
  readonly table: string;
  readonly column: string;
  readonly why: string;
}

const id = (column: string, when?: string): AgentIdColumn => ({
  column,
  ...(when ? { when } : {}),
});

/** The columns moved to an agent's folded id. */
export const AGENT_ID_REKEY: readonly AgentIdTable[] = [
  { table: 'agents', columns: [id('id'), id('reports_to'), id('created_by')] },
  {
    table: 'activity_events',
    columns: [
      id('actor_id', "actor_type = 'agent'"),
      id('resource_id', "resource_type = 'agent'"),
      // A permission change names its agent inside (`changes[].target.agentId`);
      // only an `agentId` field moves, never a name or other text that matches.
      { column: 'metadata', form: 'json-agent-id' },
    ],
  },
  { table: 'agent_connection_attachments', columns: [id('agent_id')] },
  { table: 'agent_connector_attachments', columns: [id('agent_id')] },
  { table: 'agent_file_versions', columns: [id('agent_id')] },
  { table: 'agent_pauses', columns: [id('agent_id'), id('paused_by', "paused_by_kind = 'agent'")] },
  { table: 'agent_send_policies', columns: [id('agent_id')] },
  {
    table: 'agent_send_seats',
    columns: [id('agent_id'), { column: 'caller_key', form: 'agent-prefixed' }],
  },
  {
    table: 'agent_sends',
    columns: [id('agent_id'), { column: 'caller_key', form: 'agent-prefixed' }],
  },
  { table: 'agent_work_queues', columns: [id('agent_id')] },
  {
    table: 'approvals',
    columns: [id('connector_agent_id'), id('subject_id', "subject_kind = 'agent'")],
  },
  { table: 'authors', columns: [id('minted_for_manifest_id')] },
  { table: 'canvas_doc_channels', columns: [id('opener_agent_id')] },
  { table: 'canvas_doc_grants', columns: [id('opener_agent_id'), id('target_agent_id')] },
  { table: 'chat_agent_dms', columns: [id('to_agent_id')] },
  { table: 'chat_computer_bindings', columns: [id('agent_id')] },
  { table: 'chat_messages', columns: [id('from_agent_id')] },
  // The space keeps the id it was enrolled with until DOR-5610; the join to it
  // is this table's remote member id, which does not change.
  { table: 'community_agent_enrollments', columns: [id('local_agent_id')] },
  { table: 'community_outbox', columns: [id('local_agent_id')] },
  {
    table: 'connection_access_levels',
    columns: [
      id('subject_id', "subject_type = 'agent'"),
      id('agent_id'),
      { column: 'created_by', form: 'agent-prefixed' },
    ],
  },
  {
    table: 'connection_grant_changes',
    columns: [id('actor_id', "actor_kind = 'agent'"), id('target_agent_id')],
  },
  {
    table: 'connection_agent_allowances',
    columns: [id('agent_id'), { column: 'created_by', form: 'agent-prefixed' }],
  },
  {
    table: 'connection_grant_exclusions',
    columns: [id('agent_id'), { column: 'created_by', form: 'agent-prefixed' }],
  },
  {
    table: 'connection_operation_grants',
    columns: [
      id('subject_id', "subject_type = 'agent'"),
      id('agent_id'),
      { column: 'created_by', form: 'agent-prefixed' },
    ],
  },
  { table: 'connector_agent_requests', columns: [id('agent_id')] },
  {
    table: 'connector_event_subscriptions',
    columns: [id('agent_id'), { column: 'created_by', form: 'agent-prefixed' }],
  },
  { table: 'connector_legacy_agent_revocations', columns: [id('agent_id')] },
  { table: 'connector_reconciliation_agents', columns: [id('agent_id')] },
  { table: 'connector_reconciliation_defaults', columns: [id('agent_id')] },
  {
    table: 'connector_review_requests',
    columns: [id('agent_id'), id('requester_id', "requester_kind = 'agent'")],
  },
  { table: 'connector_runtime_bindings', columns: [id('agent_id')] },
  { table: 'connector_unasked_writes', columns: [id('agent_id')] },
  { table: 'extension_agent_chats', columns: [id('agent_id')] },
  { table: 'extension_agent_sends', columns: [id('agent_id')] },
  { table: 'heartbeat_beats', columns: [id('agent_id')] },
  { table: 'heartbeat_outbox', columns: [id('agent_id'), id('to_account')] },
  { table: 'heartbeat_report_items', columns: [id('agent_id'), id('to_account')] },
  { table: 'heartbeat_state', columns: [id('agent_id')] },
  { table: 'notifications', columns: [id('agent_id'), id('subject_id', "subject_type = 'agent'")] },
  { table: 'pulse_schedules', columns: [id('agent_id')] },
  {
    table: 'relay_delivery_receipts',
    columns: [{ column: 'subject', form: 'relay-subject' }],
  },
  {
    table: 'relay_index',
    columns: [
      { column: 'subject', form: 'relay-subject' },
      { column: 'endpoint_hash', form: 'relay-subject' },
      { column: 'sender', form: 'relay-subject' },
    ],
  },
  { table: 'room_departed_seats', columns: [id('manifest_id')] },
  { table: 'session_birth_allocations', columns: [id('registered_agent_id')] },
  { table: 'session_connection_overrides', columns: [id('agent_id')] },
  { table: 'session_draft_sources', columns: [id('registered_agent_id')] },
  { table: 'session_message_acceptance_receipts', columns: [id('agent_id')] },
  { table: 'session_metadata', columns: [id('launched_by')] },
  { table: 'space_computer_agent_moves', columns: [id('agent_id')] },
  { table: 'space_computer_agents', columns: [id('agent_id')] },
  { table: 'spending_runs', columns: [id('agent_id')] },
  { table: 'todo_person_asks', columns: [id('agent_id')] },
  { table: 'todo_turns', columns: [id('agent_id')] },
  {
    table: 'todos',
    columns: [
      id('agent_id'),
      id('to_account'),
      id('assigned_by', "assigned_by_kind = 'agent'"),
      { column: 'chain_agents', form: 'json-array' },
    ],
  },
  { table: 'turn_runs', columns: [id('agent_id'), id('folder_agent_id')] },
  { table: 'unclaimed_chats', columns: [id('decided_agent_id')] },
  { table: 'wake_registrations', columns: [id('asked_by_agent_id')] },
  { table: 'work_claims', columns: [id('agent_id')] },
];

/**
 * Columns the server's boot step moves itself, because the move needs what only
 * the server holds: a browser grant is signed with the server's binding key, so
 * it is checked under the old id and signed again under the new one, and the
 * agent's own browser profile (`agent-<id>`) is renamed with it.
 */
export const AGENT_ID_MOVED_BY_SERVER: readonly KeptAgentIdColumn[] = [
  {
    table: 'agent_browser_profile_agents',
    column: 'agent_id',
    why: 'a signed grant: checked under the old id and signed again under the new one',
  },
  {
    table: 'agent_browser_profile_agents',
    column: 'profile_id',
    why: "the agent's own profile is `agent-<id>`, renamed with the agent",
  },
  { table: 'agent_browser_profiles', column: 'id', why: "the agent's own profile, `agent-<id>`" },
];

const HISTORY =
  'append-only history: SQLite refuses an update, and the audit entry links the two ids';

/** The columns that may hold an agent id and keep the old one. */
export const AGENT_ID_KEPT: readonly KeptAgentIdColumn[] = [
  { table: 'audit_events', column: 'actor_id', why: HISTORY },
  {
    table: 'prepared_chat_starts',
    column: 'owner_agent_id',
    why: 'a prepared launch belongs to the exact registered identity that was approved',
  },
  { table: 'connector_usage_attempts', column: 'actor_id', why: HISTORY },
  {
    table: 'connector_usage_attempts',
    column: 'agent_id',
    why: `${HISTORY}. No limit counts it: spending limits count spending_runs, which moves`,
  },
  {
    table: 'connector_managed_authority_scopes',
    column: 'subject_id',
    why: "mirrors the managed authority's own record of the old id; the next sync writes the new one",
  },
  {
    table: 'connector_managed_authority_outbox',
    column: 'subject_id',
    why: 'a command already hashed and sent as written; the next sync writes the new id',
  },
  {
    table: 'connector_sync_results',
    column: 'subject_id',
    why: "a connected app's own id for an issue or a team",
  },
  {
    table: 'pulse_schedules',
    column: 'agent_approval_key',
    why: 'a digest of what an agent approved, its id included; it lapses and the schedule asks again',
  },
  { table: 'pulse_schedules', column: 'agent_mode_record', why: 'a record of a past decision' },
  {
    table: 'pulse_schedules',
    column: 'approved_by',
    why: 'names an approving agent by its folder path, never its id',
  },
  { table: 'pulse_schedules', column: 'cross_agent_writer', why: 'a flag, not an id' },
  { table: 'pulse_schedules', column: 'followed_agent_changes', why: 'a flag, not an id' },
  { table: 'todos', column: 'owner_account', why: "a person's account, never an agent" },
  { table: 'work_program_claims', column: 'owner_account_id', why: "a person's account" },
  { table: 'session_limit_history', column: 'to_account_id', why: 'a runtime sign-in account' },
  { table: 'unclaimed_chats', column: 'sender_id', why: 'a chat platform user id' },
  { table: 'turn_runs', column: 'agent_place', why: 'where the agent ran, not who' },
  { table: 'run_background_work', column: 'subagent_session_id', why: 'a session id' },
  { table: 'rooms', column: 'max_agent_depth', why: 'a number' },
  { table: 'rooms', column: 'max_turns_per_agent_per_cascade', why: 'a number' },
  { table: 'session', column: 'user_agent', why: "a browser's user agent" },
  { table: 'session', column: 'wifi_agent_turns_at', why: 'a time' },
  { table: 'session_metadata', column: 'bridged_sender', why: 'a mark, not an id' },
  { table: 'chat_links', column: 'created_by', why: 'the person who asked' },
  { table: 'connections', column: 'paused_by', why: "'owner' or 'sign_in', not an id" },
  {
    table: 'relay_traces',
    column: 'subject',
    why: 'a trace of a past delivery, kept as it happened',
  },
];

function quote(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new TypeError(`Not a column name: ${name}`);
  return `"${name}"`;
}

/** The SQL that moves one column's value, with `@old`/`@new` bound. */
function setExpression(column: AgentIdColumn): { set: string; match: string } {
  const c = quote(column.column);
  const guard = column.when ? `(${column.when}) AND ` : '';
  switch (column.form ?? 'exact') {
    case 'exact':
      return {
        match: `${guard}${c} = @old`,
        set: `${c} = CASE WHEN ${guard}${c} = @old THEN @new ELSE ${c} END`,
      };
    case 'agent-prefixed':
      return {
        match: `${guard}${c} = 'agent:' || @old`,
        set: `${c} = CASE WHEN ${guard}${c} = 'agent:' || @old THEN 'agent:' || @new ELSE ${c} END`,
      };
    case 'relay-subject': {
      // `relay.agent.<namespace>.<id>`: only the last token is the id.
      const hit = `${c} LIKE 'relay.agent.%' AND substr(${c}, -(length(@old) + 1)) = '.' || @old`;
      return {
        match: `${guard}${hit}`,
        set: `${c} = CASE WHEN ${guard}${hit} THEN substr(${c}, 1, length(${c}) - length(@old)) || @new ELSE ${c} END`,
      };
    }
    case 'json-array':
    case 'json-agent-id':
      return { match: `${guard}instr(${c}, @old) > 0`, set: '' };
  }
}

/** The tables that exist in `sqlite`, so an older or a test database is moved as far as it goes. */
function existingTables(sqlite: Database.Database): Set<string> {
  const rows = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
    name: string;
  }[];
  return new Set(rows.map((row) => row.name));
}

/**
 * Move every row that names `oldId` to `newId`, across {@link AGENT_ID_REKEY}.
 * The caller holds the transaction: this runs statements and nothing else.
 *
 * @param sqlite - The database connection, inside the caller's transaction.
 * @param oldId - The id the agent was registered under.
 * @param newId - Its folded id.
 * @returns How many rows changed, per table, for the audit entry.
 */
export function rekeyAgentRows(
  sqlite: Database.Database,
  oldId: string,
  newId: string
): Record<string, number> {
  const tables = existingTables(sqlite);
  const moved: Record<string, number> = {};
  for (const { table, columns } of AGENT_ID_REKEY) {
    if (!tables.has(table)) continue;
    const plain = columns.filter((c) => c.form !== 'json-array' && c.form !== 'json-agent-id');
    let changed = 0;
    if (plain.length > 0) {
      const parts = plain.map(setExpression);
      changed += sqlite
        .prepare(
          `UPDATE ${quote(table)} SET ${parts.map((p) => p.set).join(', ')} WHERE ${parts
            .map((p) => `(${p.match})`)
            .join(' OR ')}`
        )
        .run({ old: oldId, new: newId }).changes;
    }
    for (const column of columns.filter(
      (c) => c.form === 'json-array' || c.form === 'json-agent-id'
    )) {
      changed += rekeyJson(sqlite, table, column, oldId, newId);
    }
    if (changed > 0) moved[table] = changed;
  }
  return moved;
}

/** Every `agentId` field equal to `oldId`, at any depth, as `newId`; nothing else. */
function swapAgentIds(value: unknown, oldId: string, newId: string): unknown {
  if (Array.isArray(value)) return value.map((item) => swapAgentIds(item, oldId, newId));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === 'agentId' && item === oldId ? newId : swapAgentIds(item, oldId, newId),
      ])
    );
  }
  return value;
}

/**
 * Replace `oldId` with `newId` inside a JSON column: the elements of an array
 * (`json-array`), or an `agentId` field at any depth (`json-agent-id`).
 */
function rekeyJson(
  sqlite: Database.Database,
  table: string,
  column: AgentIdColumn,
  oldId: string,
  newId: string
): number {
  const c = quote(column.column);
  const rows = sqlite
    .prepare(`SELECT rowid AS rid, ${c} AS value FROM ${quote(table)} WHERE instr(${c}, ?) > 0`)
    .all(oldId) as { rid: number; value: string }[];
  const write = sqlite.prepare(`UPDATE ${quote(table)} SET ${c} = ? WHERE rowid = ?`);
  let changed = 0;
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      continue;
    }
    let swapped: unknown;
    if (column.form === 'json-array') {
      if (!Array.isArray(parsed)) continue;
      swapped = parsed.map((item) => (item === oldId ? newId : item));
    } else {
      swapped = swapAgentIds(parsed, oldId, newId);
    }
    const next = JSON.stringify(swapped);
    if (next === JSON.stringify(parsed)) continue;
    write.run(next, row.rid);
    changed += 1;
  }
  return changed;
}
