import type { PoolClient } from 'pg';
import type { ExportJobScope } from './authority.js';
import { fileNumber, type ExportFormat } from './data-segments.js';

/** Most rows in one collection file. */
export const COLLECTION_FILE_ROWS = 100_000;
/** Rows read per query. */
const PAGE_ROWS = 1_000;

/** The manifest's name for each collection. */
export type CollectionKey =
  | 'channels'
  | 'members'
  | 'agents'
  | 'channelMembers'
  | 'agentChannelMembers'
  | 'auditEvents'
  | 'bans'
  | 'reports'
  | 'memberReports';

/** Files and rows written for one collection. */
export interface CollectionTally {
  files: string[];
  count: number;
}

/** Every collection's tally, in manifest order. */
export type CollectionTallies = Record<CollectionKey, CollectionTally>;

/** A fresh, empty tally for every collection. */
export function emptyTallies(): CollectionTallies {
  return {
    channels: { files: [], count: 0 },
    members: { files: [], count: 0 },
    agents: { files: [], count: 0 },
    channelMembers: { files: [], count: 0 },
    agentChannelMembers: { files: [], count: 0 },
    auditEvents: { files: [], count: 0 },
    bans: { files: [], count: 0 },
    reports: { files: [], count: 0 },
    memberReports: { files: [], count: 0 },
  };
}

/** Whose collections an export writes. */
export interface CollectionScope {
  communityId: string;
  scope: ExportJobScope;
  /** Personal scope: the requester. Null for evidence, which has none. */
  memberId: string | null;
  /** Personal scope: the exported channels. */
  channelIds: readonly string[];
  /** The archive format the job writes (see `ExportFormat`). */
  format: ExportFormat;
}

interface KeyColumn {
  column: string;
  type: 'uuid' | 'timestamptz';
  field: string;
}

interface CollectionSpec {
  key: CollectionKey;
  prefix: string;
  /** `SELECT ... WHERE ...` with `$1` community, `$2` member, `$3` channels. */
  select: string;
  keys: KeyColumn[];
  line(row: Record<string, unknown>): string;
}

const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : null);
const uuidKey = (column: string, field: string): KeyColumn => ({ column, type: 'uuid', field });

function specs(scope: ExportJobScope, format: ExportFormat): CollectionSpec[] {
  // An evidence export holds the whole community, as an owner export does.
  const owner = scope !== 'personal';
  const list: CollectionSpec[] = [
    {
      key: 'channels',
      prefix: 'channels',
      select: `SELECT c.id,c.name,c.description,c.visibility,c.archived,c.created_at,c.auto_join,
          c.slow_mode_seconds,c.kind,c.dm_member_id,c.dm_agent_id
        FROM channels c WHERE c.community_id=$1 ${owner ? '' : 'AND c.id=ANY($3::uuid[])'}`,
      keys: [uuidKey('c.id', 'id')],
      line: (row) =>
        JSON.stringify({
          id: row.id,
          name: row.name,
          description: row.description,
          visibility: row.visibility,
          archived: row.archived,
          created_at: iso(row.created_at),
          auto_join: row.auto_join,
          slow_mode_seconds: row.slow_mode_seconds,
          // Only on a direct message (DOR-2955), so every channel's line reads as it always did.
          ...(row.kind === 'dm'
            ? { kind: 'dm', dm_member_id: row.dm_member_id, dm_agent_id: row.dm_agent_id }
            : {}),
        }),
    },
    {
      key: 'members',
      prefix: 'members',
      // LEFT JOIN: an erased member keeps their husk row, with no account and so no email. A
      // personal export holds only the requester's own row, and in format 3 their agents' rows,
      // as their own export holds their agents. Format 2 lists people only; format 3 lists every
      // member row with its kind, so an import can tell people from agents.
      // member-kind: export-with-kind
      select: `SELECT m.id,m.display_name,m.handle,m.role,m.active,m.created_at,m.removed_at,u.email,
          m.muted_until,m.rules_accepted_version,m.kind,m.owner_member_id
        FROM members m LEFT JOIN "user" u ON u.id=m.user_id
        WHERE m.community_id=$1 ${format === 2 ? "AND m.kind='person'" : ''}
          ${owner ? '' : format === 2 ? 'AND m.id=$2' : 'AND (m.id=$2 OR m.owner_member_id=$2)'}`,
      keys: [uuidKey('m.id', 'id')],
      line: (row) =>
        JSON.stringify({
          id: row.id,
          display_name: row.display_name,
          handle: row.handle,
          role: row.role,
          active: row.active,
          created_at: iso(row.created_at),
          removed_at: iso(row.removed_at),
          email: row.email ?? null,
          muted_until: iso(row.muted_until),
          rules_accepted_version: row.rules_accepted_version,
          ...(format === 3 ? { kind: row.kind, owner_member_id: row.owner_member_id } : {}),
        }),
    },
    {
      key: 'agents',
      prefix: 'agents',
      select: `SELECT a.id,a.owner_member_id,a.display_name,a.handle,a.active,a.created_at,a.revoked_at,
          a.runs_on,a.last_seen_at
        FROM agents a WHERE a.community_id=$1 ${owner ? '' : 'AND a.owner_member_id=$2'}`,
      keys: [uuidKey('a.id', 'id')],
      line: (row) =>
        JSON.stringify({
          id: row.id,
          owner_member_id: row.owner_member_id,
          display_name: row.display_name,
          handle: row.handle,
          active: row.active,
          created_at: iso(row.created_at),
          revoked_at: iso(row.revoked_at),
          runs_on: row.runs_on,
          last_seen_at: iso(row.last_seen_at),
        }),
    },
    {
      key: 'channelMembers',
      prefix: 'channel-members',
      select: `SELECT cm.channel_id,cm.member_id,cm.joined_at FROM channel_members cm
        WHERE cm.community_id=$1
        ${owner ? '' : 'AND cm.member_id=$2 AND cm.channel_id=ANY($3::uuid[])'}`,
      keys: [uuidKey('cm.channel_id', 'channel_id'), uuidKey('cm.member_id', 'member_id')],
      line: (row) =>
        JSON.stringify({
          channel_id: row.channel_id,
          member_id: row.member_id,
          joined_at: iso(row.joined_at),
        }),
    },
    {
      key: 'agentChannelMembers',
      prefix: 'agent-channel-members',
      select: `SELECT acm.channel_id,acm.agent_id,acm.joined_at FROM agent_channel_members acm
        WHERE acm.community_id=$1
        ${
          owner
            ? ''
            : `AND acm.channel_id=ANY($3::uuid[]) AND acm.agent_id IN (
                 SELECT id FROM agents WHERE owner_member_id=$2 AND community_id=$1)`
        }`,
      keys: [uuidKey('acm.channel_id', 'channel_id'), uuidKey('acm.agent_id', 'agent_id')],
      line: (row) =>
        JSON.stringify({
          channel_id: row.channel_id,
          agent_id: row.agent_id,
          joined_at: iso(row.joined_at),
        }),
    },
  ];
  // An owner export leaves out audit rows the host withheld (a takedown it chose not to tell
  // the owner about), so the export does not undo that. Evidence is for the authorities, not
  // the owner, and keeps them.
  if (owner)
    list.push({
      key: 'auditEvents',
      prefix: 'audit-events',
      // Who filed a report about the person exporting stays out of it (see reports below). The
      // CASE order matters: only a report.create row's subject is a report's id.
      select: `SELECT ae.id,ae.community_id,
          CASE WHEN ae.action<>'report.create' THEN ae.actor_member_id
            WHEN EXISTS(SELECT 1 FROM reports r
              JOIN entries e ON e.id=r.entry_id AND e.community_id=r.community_id
              LEFT JOIN agents a ON a.id=e.author_agent_id
              WHERE r.id=ae.subject_id::uuid
                AND COALESCE(a.owner_member_id,e.author_member_id)=$2::uuid) THEN NULL
            ELSE ae.actor_member_id END AS actor_member_id,
          ae.actor_kind,ae.action,ae.subject_id,
          ae.prior_state,ae.next_state,ae.changed_fields,ae.created_at,ae.decision,
          ae.created_at::text AS created_at_key
        FROM audit_events ae WHERE ae.community_id=$1
        ${scope === 'evidence' ? '' : 'AND NOT ae.withheld'}`,
      // The key is read as text: a JavaScript Date keeps milliseconds, the column microseconds.
      keys: [
        { column: 'ae.created_at', type: 'timestamptz', field: 'created_at_key' },
        uuidKey('ae.id', 'id'),
      ],
      line: (row) =>
        JSON.stringify({
          id: row.id,
          community_id: row.community_id,
          actor_member_id: row.actor_member_id,
          actor_kind: row.actor_kind,
          action: row.action,
          subject_id: row.subject_id,
          prior_state: row.prior_state,
          next_state: row.next_state,
          changed_fields: row.changed_fields,
          created_at: iso(row.created_at),
          // A watch-only check's record: codes, a keyed hash and timings, never the message.
          ...(row.decision ? { decision: row.decision } : {}),
        }),
    });
  // Bans are the moderators' record, so owner and evidence exports carry them and a personal
  // export does not. A confirmed email is the account's, as the members collection already shows
  // it, so an import elsewhere can key the ban again. The stored key goes too, for a ban whose
  // account is gone: it matches only on this same host, with this same auth secret.
  if (owner)
    list.push({
      key: 'bans',
      prefix: 'bans',
      select: `SELECT b.id,b.member_id,b.actor_member_id,b.email_hash,b.reason,b.created_at,
          b.lifted_at,CASE WHEN u."emailVerified" THEN u.email END AS email
        FROM bans b LEFT JOIN "user" u ON u.id=b.user_id WHERE b.community_id=$1`,
      keys: [uuidKey('b.id', 'id')],
      line: (row) =>
        JSON.stringify({
          id: row.id,
          member_id: row.member_id,
          actor_member_id: row.actor_member_id,
          email: row.email ?? null,
          email_hash: row.email_hash ?? null,
          reason: row.reason,
          created_at: iso(row.created_at),
          lifted_at: iso(row.lifted_at),
        }),
    });
  // Reports are the moderators' record too: owner and evidence exports carry every one. A
  // personal export carries the reports the person filed, which are theirs, without who
  // resolved them. Nobody learns who reported them this way: a report about the person exporting
  // (their message, or their agent's) goes without its reporter, and without the note, whose words
  // can say who wrote it. Evidence has no such person.
  list.push({
    key: 'reports',
    prefix: 'reports',
    select: `SELECT r.id,r.entry_id,r.source,
        CASE WHEN COALESCE(a.owner_member_id,e.author_member_id)=$2::uuid THEN NULL
          ELSE r.reporter_member_id END AS reporter_member_id,
        r.check_name,r.reason,
        CASE WHEN COALESCE(a.owner_member_id,e.author_member_id)=$2::uuid THEN NULL
          ELSE r.note END AS note,
        r.status,r.action,${owner ? 'r.resolver_member_id' : 'NULL::uuid AS resolver_member_id'},
        r.created_at,r.resolved_at
      FROM reports r
      JOIN entries e ON e.id=r.entry_id AND e.community_id=r.community_id
      LEFT JOIN agents a ON a.id=e.author_agent_id
      WHERE r.community_id=$1 ${owner ? '' : 'AND r.reporter_member_id=$2'}`,
    keys: [uuidKey('r.id', 'id')],
    line: (row) =>
      JSON.stringify({
        id: row.id,
        entry_id: row.entry_id,
        source: row.source,
        reporter_member_id: row.reporter_member_id,
        check_name: row.check_name,
        reason: row.reason,
        note: row.note,
        status: row.status,
        action: row.action,
        resolver_member_id: row.resolver_member_id,
        created_at: iso(row.created_at),
        resolved_at: iso(row.resolved_at),
      }),
  });
  // Reports of a person follow the same rules: every one for an owner or evidence, the
  // requester's own for a personal export, and no reporter or note on one about the exporter.
  list.push({
    key: 'memberReports',
    prefix: 'member-reports',
    select: `SELECT mr.id,mr.subject_member_id,
        CASE WHEN mr.subject_member_id=$2::uuid THEN NULL
          ELSE mr.reporter_member_id END AS reporter_member_id,
        mr.reason,
        CASE WHEN mr.subject_member_id=$2::uuid THEN NULL ELSE mr.note END AS note,
        mr.status,mr.action,
        ${owner ? 'mr.resolver_member_id' : 'NULL::uuid AS resolver_member_id'},
        mr.created_at,mr.resolved_at
      FROM member_reports mr
      WHERE mr.community_id=$1 ${owner ? '' : 'AND mr.reporter_member_id=$2'}`,
    keys: [uuidKey('mr.id', 'id')],
    line: (row) =>
      JSON.stringify({
        id: row.id,
        subject_member_id: row.subject_member_id,
        reporter_member_id: row.reporter_member_id,
        reason: row.reason,
        note: row.note,
        status: row.status,
        action: row.action,
        resolver_member_id: row.resolver_member_id,
        created_at: iso(row.created_at),
        resolved_at: iso(row.resolved_at),
      }),
  });
  return list;
}

async function* collectionPages(
  client: PoolClient,
  scope: CollectionScope,
  spec: CollectionSpec
): AsyncGenerator<Record<string, unknown>[]> {
  let after: unknown[] | null = null;
  const order = spec.keys.map((key) => key.column).join(',');
  while (true) {
    const params: unknown[] = [scope.communityId, scope.memberId, scope.channelIds];
    let keyset = '';
    if (after) {
      const placeholders = spec.keys.map(
        (key, index) => `$${params.length + index + 1}::${key.type}`
      );
      params.push(...after);
      keyset = `AND (${order}) > (${placeholders.join(',')})`;
    }
    params.push(PAGE_ROWS);
    // Every query names all three scope parameters, so each has a type even where unused.
    const page = await client.query<Record<string, unknown>>(
      `WITH exported AS (SELECT $2::uuid AS member_id,$3::uuid[] AS channel_ids)
       ${spec.select} ${keyset} ORDER BY ${order} LIMIT $${params.length}`,
      params
    );
    if (!page.rows.length) return;
    yield page.rows;
    const last = page.rows[page.rows.length - 1];
    after = spec.keys.map((key) => last[key.field]);
    if (page.rows.length < PAGE_ROWS) return;
  }
}

/** One collection file: its archive name and its NDJSON bytes, read as the writer consumes it. */
export interface CollectionFile {
  name: string;
  source: AsyncIterable<Uint8Array>;
}

const encoder = new TextEncoder();

/**
 * Every collection file of an export, in order, read through `client` (a `REPEATABLE READ`
 * transaction, so names, roles and memberships agree with each other). A file ends at
 * {@link COLLECTION_FILE_ROWS} rows or once it holds `fileBytes` bytes. A file is yielded only
 * once its first page has been read, so an empty collection writes no file. Consume each file's
 * source fully before asking for the next file; `tallies` records names and row counts.
 */
export async function* collectionFiles(
  client: PoolClient,
  scope: CollectionScope,
  tallies: CollectionTallies,
  fileBytes: number
): AsyncGenerator<CollectionFile> {
  for (const spec of specs(scope.scope, scope.format)) {
    const pages = collectionPages(client, scope, spec);
    let buffered: Record<string, unknown>[] = [];
    let offset = 0;
    let exhausted = false;
    const nextRow = async (): Promise<Record<string, unknown> | null> => {
      if (offset >= buffered.length) {
        if (exhausted) return null;
        const next = await pages.next();
        if (next.done) {
          exhausted = true;
          return null;
        }
        buffered = next.value;
        offset = 0;
      }
      return buffered[offset++];
    };
    // The row that starts the next file, set by the previous file's source when it is cut.
    const cut: { next: Record<string, unknown> | null } = { next: await nextRow() };
    while (cut.next) {
      const tally = tallies[spec.key];
      const name = `${spec.prefix}/${fileNumber(tally.files.length + 1)}.ndjson`;
      tally.files.push(name);
      const start = cut.next;
      cut.next = null;
      const source = async function* () {
        let rows = 0;
        let bytes = 0;
        let chunk: string[] = [];
        let row: Record<string, unknown> | null = start;
        while (row) {
          const line = `${spec.line(row)}\n`;
          chunk.push(line);
          rows++;
          bytes += Buffer.byteLength(line);
          tally.count++;
          if (chunk.length >= PAGE_ROWS) {
            yield encoder.encode(chunk.join(''));
            chunk = [];
          }
          row = await nextRow();
          if (row && (rows >= COLLECTION_FILE_ROWS || bytes >= fileBytes)) {
            cut.next = row;
            row = null;
          }
        }
        if (chunk.length) yield encoder.encode(chunk.join(''));
      };
      yield { name, source: source() };
    }
  }
}
