/**
 * Fill a DorkOS database with a big made-up home for the release upgrade rows (DOR-5740).
 *
 * The release-qa job upgrades the last published version to the candidate over this home, so it
 * has to look like a real one in size and shape without holding anybody's data:
 *
 * - **Scale** comes from `seed-stats.json`: row counts per table, taken from a QA real-data run.
 *   Counts only. No ids, no text, no values ever leave the machine they were counted on.
 * - **Shape** comes from the Drizzle schema in this checkout (column types, enums, foreign keys)
 *   plus the live table layout of the database being filled, which the OLD build created. A
 *   column the old build has and this schema does not falls back to its SQL type.
 * - **Edge cases we have hit** are planted on purpose: an audit chain with one broken link,
 *   turns with no model, Work-queue items. Config edge cases are `seed-config.py`'s job.
 *
 * Every value is invented here. Text is `qa-` plus random letters, ids are random, times fall in
 * the 25 days before the day it runs (`values.ts` says why never a fixed date). Everything else is
 * deterministic for a given `--seed`, so a red row reproduces.
 *
 * Usage (the database must already hold the OLD build's schema, and its server must be stopped):
 *   node scripts/release-qa/seed/bundle.mjs <seed.mjs>
 *   RELEASE_QA_SQLITE_FROM=<old prefix>/node_modules/dorkos/package.json node <seed.mjs> \
 *     --db <home>/dork.db --stats scripts/release-qa/seed/seed-stats.json --manifest <out.json> [--scale 1] [--seed 5740]
 *
 * Exits 1 when a table the upgrade rows depend on got under 95% of its target, so a seed that
 * silently came out small can never pass for a big one.
 *
 * @module scripts/release-qa/seed/seed-home
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as schema from '../../../packages/db/src/schema/index.js';
import { seedAuditChain } from './audit-chain.js';
import { sessionEventRow, sessionIds } from './session-events.js';
import {
  type ColumnInfo,
  type ColumnRule,
  isListName,
  pick,
  plainValue,
  rand,
  setSeed,
  valueFor,
  DAY,
  NOW,
} from './values.js';

// `bundle.mjs` builds this file into one script, so it runs anywhere Node does. better-sqlite3 comes
// from the OLD build's own install (RELEASE_QA_SQLITE_FROM names its package.json): that copy was
// compiled on the machine that runs the rows.

const { values: args } = parseArgs({
  options: {
    db: { type: 'string' },
    stats: { type: 'string' },
    manifest: { type: 'string' },
    scale: { type: 'string', default: '1' },
    seed: { type: 'string', default: '5740' },
  },
});
if (!args.db || !args.stats || !args.manifest) {
  console.error(
    'usage: RELEASE_QA_SQLITE_FROM=<old dorkos package.json> node seed.mjs --db <dork.db> --stats <seed-stats.json> --manifest <out.json> [--scale N] [--seed N]'
  );
  process.exit(2);
}
const scale = Number(args.scale);
const stats = JSON.parse(readFileSync(args.stats, 'utf8')) as { counts: Record<string, number> };
setSeed(Number(args.seed));

// ---------------------------------------------------------------- what the schema says
/** One foreign key, possibly over several columns, which must then come from one parent row. */
interface Fk {
  from: string[];
  table: string;
  to: string[];
}
/** What a table's CHECK constraints say, read from the old build's own SQL. */
interface TableRules {
  columns: Map<string, ColumnRule>;
  /** `(a IS NULL) <> (b IS NULL)`: exactly one of the two is set. */
  exactlyOne: [string, string][];
}

const drizzleColumns = new Map<string, Map<string, Record<string, unknown>>>();
for (const value of Object.values(schema)) {
  if (!is(value, SQLiteTable)) continue;
  const cfg = getTableConfig(value);
  const cols = new Map<string, Record<string, unknown>>();
  for (const c of cfg.columns) cols.set(c.name, c as unknown as Record<string, unknown>);
  drizzleColumns.set(cfg.name, cols);
}

/** Set by `bundle.mjs` from a read of the server source: columns read with SQLite's JSON functions. */
declare const __RELEASE_QA_JSON_COLUMNS__: { templ: string[]; raw: string[] };
/** "table.column" pairs the server reads as JSON, plus bare column names raw SQL reads as JSON. */
const jsonRead = new Set<string>();
const jsonReadAnyTable = new Set<string>(__RELEASE_QA_JSON_COLUMNS__.raw);
for (const ref of __RELEASE_QA_JSON_COLUMNS__.templ) {
  const [tableVar, prop] = ref.split('.');
  const table = (schema as Record<string, unknown>)[tableVar];
  if (!is(table, SQLiteTable)) continue;
  const col = (table as unknown as Record<string, { name?: string }>)[prop];
  if (col?.name) jsonRead.add(`${getTableConfig(table).name}.${col.name}`);
}

const db = new Database(args.db);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const sqliteTables = (
  db
    .prepare(
      "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and sql not like 'CREATE VIRTUAL%'"
    )
    .all() as { name: string }[]
).map((r) => r.name);
const shadow = new Set(
  sqliteTables.filter((t) =>
    sqliteTables.some((v) => t !== v && t.startsWith(`${v}_`) && /_fts/.test(t))
  )
);
/** Tables the seed never fills: auth would turn sign-in on, FTS shadows are trigger-fed, audit is built below. */
const NEVER = new Set([
  '__drizzle_migrations',
  'user',
  'account',
  'session',
  'apikey',
  'verification',
  'owner_factors',
  'passkey',
  'two_factor',
  'push_subscriptions',
  'audit_events',
]);

function columnsOf(table: string): ColumnInfo[] {
  const rows = db.prepare(`pragma table_info("${table}")`).all() as {
    name: string;
    type: string;
    notnull: number;
    pk: number;
    dflt_value: unknown;
  }[];
  const dz = drizzleColumns.get(table);
  return rows.map((r) => {
    const d = dz?.get(r.name);
    const config = (d?.config ?? {}) as Record<string, unknown>;
    return {
      name: r.name,
      sqlType: r.type.toUpperCase(),
      notNull: r.notnull === 1,
      pk: r.pk > 0,
      hasDefault: r.dflt_value !== null,
      enumValues: (d?.enumValues as readonly string[] | undefined)?.length
        ? (d?.enumValues as readonly string[])
        : undefined,
      dataType: d?.dataType as string | undefined,
      columnType: d?.columnType as string | undefined,
      mode: (config.mode as string | undefined) ?? (d?.mode as string | undefined),
    };
  });
}
function fksOf(table: string): Fk[] {
  const rows = db.prepare(`pragma foreign_key_list("${table}")`).all() as {
    id: number;
    seq: number;
    from: string;
    table: string;
    to: string | null;
  }[];
  const byId = new Map<number, Fk>();
  for (const r of rows.sort((a, b) => a.id - b.id || a.seq - b.seq)) {
    const fk = byId.get(r.id) ?? { from: [], table: r.table, to: [] };
    fk.from.push(r.from);
    fk.to.push(r.to ?? 'rowid');
    byId.set(r.id, fk);
  }
  return [...byId.values()];
}

/**
 * The CHECK constraints the seed can honour without knowing the feature: value lists, JSON
 * object or array, a length cap, and "exactly one of these two". Anything else is left to
 * retries, and a table that stays short shows up in the manifest.
 */
function rulesOf(table: string): TableRules {
  const sql =
    (
      db.prepare("select sql from sqlite_master where type = 'table' and name = ?").get(table) as
        { sql: string } | undefined
    )?.sql ?? '';
  const col = String.raw`(?:"${table}"\.)?[\`"]?(\w+)[\`"]?`;
  const rules: TableRules = { columns: new Map(), exactlyOne: [] };
  const rule = (c: string) => {
    const r = rules.columns.get(c) ?? {};
    rules.columns.set(c, r);
    return r;
  };
  for (const m of sql.matchAll(
    new RegExp(String.raw`CHECK\s*\(\s*${col}\s+IN\s*\(([^)]*)\)\s*\)`, 'g')
  )) {
    const items = m[2].split(',').map((s) => s.trim());
    rule(m[1]).inList = items.map((s) =>
      /^'.*'$/.test(s) ? s.slice(1, -1).replace(/''/g, "'") : Number(s)
    );
  }
  for (const m of sql.matchAll(
    new RegExp(String.raw`json_type\(\s*${col}\s*\)\s*=\s*'(object|array)'`, 'g')
  )) {
    rule(m[1]).json = m[2] as 'object' | 'array';
  }
  for (const m of sql.matchAll(new RegExp(String.raw`length\(\s*${col}\s*\)\s*<=\s*(\d+)`, 'g'))) {
    rule(m[1]).maxLength = Number(m[2]);
  }
  for (const m of sql.matchAll(
    new RegExp(String.raw`\(\s*${col}\s+IS NULL\s*\)\s*<>\s*\(\s*${col}\s+IS NULL\s*\)`, 'g')
  )) {
    rules.exactlyOne.push([m[1], m[2]]);
  }
  return rules;
}

// ---------------------------------------------------------------- order: parents before children
const targets = new Map<string, number>();
for (const t of sqliteTables) {
  if (NEVER.has(t) || shadow.has(t)) continue;
  const n = Math.round((stats.counts[t] ?? 0) * scale);
  if (n > 0) targets.set(t, n);
}
// Edge cases real homes reached but the counted home happened not to hold.
for (const [t, n] of Object.entries({ agent_work_queues: 6, agent_work_items: 240 })) {
  if (sqliteTables.includes(t) && !targets.has(t))
    targets.set(t, Math.max(1, Math.round(n * Math.min(1, scale * 4))));
}
// A child needs at least one parent row to point at.
let grew = true;
while (grew) {
  grew = false;
  for (const t of [...targets.keys()]) {
    const cols = columnsOf(t);
    for (const fk of fksOf(t)) {
      const col = cols.find((c) => c.name === fk.from[0]);
      if (
        col?.notNull &&
        fk.table !== t &&
        !targets.has(fk.table) &&
        !NEVER.has(fk.table) &&
        sqliteTables.includes(fk.table)
      ) {
        targets.set(fk.table, 1);
        grew = true;
      }
    }
  }
}
const order: string[] = [];
const visiting = new Set<string>();
function visit(t: string): void {
  if (order.includes(t) || visiting.has(t)) return;
  visiting.add(t);
  for (const fk of fksOf(t)) if (fk.table !== t && targets.has(fk.table)) visit(fk.table);
  visiting.delete(t);
  order.push(t);
}
for (const t of targets.keys()) visit(t);

// ---------------------------------------------------------------- values
/** Parent key tuples already written, per "table.col1,col2", sampled for children. */
const keys = new Map<string, unknown[][]>();
const KEY_SAMPLE = 50_000;
function parentKeys(table: string, columns: string[]): unknown[][] {
  const k = `${table}.${columns.join(',')}`;
  let ks = keys.get(k);
  if (!ks) {
    const sel = columns.map((c) => `"${c}"`).join(', ');
    ks = db
      .prepare(`select ${sel} from "${table}" order by random() limit ${KEY_SAMPLE}`)
      .raw()
      .all() as unknown[][];
    keys.set(k, ks);
  }
  return ks;
}

// ---------------------------------------------------------------- fill
interface TableResult {
  target: number;
  inserted: number;
  refused: number;
  firstError?: string;
}
const results: Record<string, TableResult> = {};
const BATCH = 5_000;

for (const table of order) {
  const target = targets.get(table)!;
  const cols = columnsOf(table);
  const fks = fksOf(table).filter(
    (f) => f.table !== table || cols.find((c) => c.name === f.from[0])?.notNull === false
  );
  const rules = rulesOf(table);
  // An INTEGER PRIMARY KEY on its own is the rowid: let SQLite number it.
  const pkCols = cols.filter((c) => c.pk);
  const autoPk = pkCols.length === 1 && pkCols[0].sqlType === 'INTEGER' ? pkCols[0].name : null;
  const writable = cols.filter((c) => c.name !== autoPk);
  const at = new Map(writable.map((c, i) => [c.name, i]));
  const before = (db.prepare(`select count(*) as n from "${table}"`).get() as { n: number }).n;
  const colList = writable.map((c) => `"${c.name}"`).join(', ');
  const qs = writable.map(() => '?').join(', ');
  const stmt = db.prepare(`insert or ignore into "${table}" (${colList}) values (${qs})`);
  const strict = db.prepare(`insert into "${table}" (${colList}) values (${qs})`);
  const res: TableResult = { target, inserted: 0, refused: 0 };
  let attempts = 0;
  const maxAttempts = target * 10 + 100;
  const readsJson = new Set(
    writable
      .filter((c) => jsonRead.has(`${table}.${c.name}`) || jsonReadAnyTable.has(c.name))
      .map((c) => c.name)
  );
  // session_events holds stored events the server parses: they get their own generator.
  const events = table === 'session_events' ? sessionIds(target) : null;
  let eventIndex = 0;
  // A real home always holds some turn text just past its 30 days, waiting for the next sweep.
  // That sweep is boot work a release can make slower (0.153.0 did), so about one day of it (3%, a home that sweeps daily) is planted old.
  const expiring = table === 'turn_context_bodies' ? at.get('created_at') : undefined;
  const makeRow = (): unknown[] | null => {
    if (events)
      return sessionEventRow(
        writable.map((c) => c.name),
        eventIndex++,
        events
      );
    const row = makeRandomRow();
    if (row && expiring !== undefined && rand() < 0.03)
      row[expiring] = new Date(NOW - (31 + rand() * 29) * DAY).toISOString();
    return row;
  };
  const makeRandomRow = (): unknown[] | null => {
    const row = writable.map((c) => {
      const v = valueFor(c, rules.columns.get(c.name));
      // The server reads this column as JSON: whatever kind of value the name suggests, it must parse.
      if (readsJson.has(c.name) && v !== null && typeof v === 'string' && !/^[[{]/.test(v))
        return isListName(c.name) ? '[]' : '{}';
      return v;
    });
    for (const fk of fks) {
      if (fk.table === table) {
        fk.from.forEach((f) => at.has(f) && (row[at.get(f)!] = null));
        continue;
      }
      const ks = parentKeys(fk.table, fk.to);
      const nullable = fk.from.every((f) => cols.find((c) => c.name === f)?.notNull === false);
      const tuple = ks.length && !(nullable && rand() < 0.1) ? pick(ks) : null;
      if (!tuple && !nullable) return null;
      fk.from.forEach((f, i) => at.has(f) && (row[at.get(f)!] = tuple ? tuple[i] : null));
    }
    for (const [a, b] of rules.exactlyOne) {
      const [keep, drop] = rand() < 0.5 ? [a, b] : [b, a];
      const ki = at.get(keep);
      if (ki !== undefined && row[ki] === null) row[ki] = plainValue(writable[ki]);
      if (at.has(drop)) row[at.get(drop)!] = null;
    }
    return row;
  };
  while (res.inserted < target && attempts < maxAttempts) {
    const n = Math.min(BATCH, target - res.inserted);
    db.transaction(() => {
      for (let i = 0; i < n; i++) {
        attempts++;
        const row = makeRow();
        if (!row) {
          res.refused++;
          res.firstError ??= 'a required parent table is empty';
          continue;
        }
        try {
          if (stmt.run(...row).changes) res.inserted++;
          else {
            res.refused++;
            // INSERT OR IGNORE says nothing about why: ask once without it, so the manifest can.
            if (!res.firstError) {
              try {
                strict.run(...row);
                res.inserted++;
              } catch (e) {
                res.firstError = String((e as Error).message).slice(0, 200);
              }
            }
          }
        } catch (e) {
          res.refused++;
          res.firstError ??= String((e as Error).message).slice(0, 200);
        }
      }
    })();
    if (attempts > 500 && res.inserted === 0) break;
  }
  // Parents changed: children re-read their keys.
  for (const k of [...keys.keys()]) if (k.startsWith(`${table}.`)) keys.delete(k);
  results[table] = res;
  const after = (db.prepare(`select count(*) as n from "${table}"`).get() as { n: number }).n;
  console.log(
    `${table.padEnd(44)} target ${String(target).padStart(8)}  inserted ${String(after - before).padStart(8)}${res.firstError ? `  first refusal: ${res.firstError}` : ''}`
  );
}

// ---------------------------------------------------------------- the audit chain, with one broken link
const auditTarget = Math.round((stats.counts.audit_events ?? 0) * scale);
const audit =
  sqliteTables.includes('audit_events') && auditTarget > 0
    ? seedAuditChain(db, auditTarget, new Set(columnsOf('audit_events').map((c) => c.name)), BATCH)
    : { rows: 0, brokenSeq: null, brokenHash: null };
console.log(
  `${'audit_events'.padEnd(44)} target ${String(auditTarget).padStart(8)}  inserted ${String(audit.rows).padStart(8)}  planted break at seq ${audit.brokenSeq}`
);

db.pragma('wal_checkpoint(TRUNCATE)');
const fkViolations = (db.prepare('pragma foreign_key_check').all() as unknown[]).length;
const integrity = (db.prepare('pragma integrity_check').all() as { integrity_check: string }[]).map(
  (r) => r.integrity_check
);
db.close();

// ---------------------------------------------------------------- verdict
/** The tables the upgrade rows compare. A seed short on any of them is not the big home it claims to be. */
const CORE = [
  'agents',
  'session_events',
  'messages',
  'activity_events',
  'turn_contexts',
  'turn_runs',
  'room_entries',
  'rooms',
  'todos',
  'pulse_schedules',
  'pulse_runs',
  'canvas_documents',
  'connection_operation_grants',
];
const short = CORE.filter(
  (t) =>
    // A core table the old build has but the seed never filled is short too, not skipped.
    (sqliteTables.includes(t) && !results[t] && (stats.counts[t] ?? 0) > 0) ||
    (results[t] && results[t].inserted < results[t].target * 0.95)
).map((t) =>
  results[t]
    ? `${t} ${results[t].inserted}/${results[t].target}${results[t].firstError ? ` (${results[t].firstError})` : ''}`
    : `${t} never filled`
);
const manifest = {
  version: 1,
  seed: Number(args.seed),
  scale,
  tables: results,
  audit,
  fkViolations,
  integrity,
  short,
  rows: Object.values(results).reduce((s, r) => s + r.inserted, 0) + audit.rows,
};
writeFileSync(args.manifest, `${JSON.stringify(manifest, null, 1)}\n`);
console.log(
  `seeded ${manifest.rows} rows in ${Object.keys(results).length + (audit.rows ? 1 : 0)} tables; fk violations ${fkViolations}; integrity ${integrity.join(',')}`
);
if (short.length || fkViolations || integrity.join() !== 'ok') {
  console.error(
    `SEED SHORT OR BROKEN: ${short.join('; ') || ''}${fkViolations ? ` fk ${fkViolations}` : ''}`
  );
  process.exit(1);
}
