/**
 * A stand-in for the `pg` module over one PGlite session (DOR-5402 spike, never merged).
 *
 * The space code talks to Postgres through `pg`'s `Pool` and `Client`. The spike's bundle and its
 * vitest config resolve `pg` to this file. Every `Pool` and `Client` made for the same URL shares
 * one PGlite instance, registered by the spike with {@link registerStore}. PGlite has ONE session,
 * so this file is the queue in front of it:
 *
 * - One holder at a time. `pool.connect()` waits for the lock and `release()` frees it;
 *   `pool.query()` takes it for one statement; a standalone `Client` takes it per statement, and
 *   from `BEGIN` to its end.
 * - A second ask from code that already holds the session is never merged into it. It waits like
 *   any other, and a wait over {@link WAIT_LIMIT_MS} throws a {@link SecondConnectionError} that
 *   names the waiter's stack and the holder's. Each one is a finding: code that needs two
 *   connections.
 * - A query with no parameters goes through `exec()` (several statements, one result each, as
 *   `pg`'s simple protocol). One with parameters goes through `query()`.
 * - Types match `pg` exactly: PGlite hands back raw text and `pg-types` (the parser `pg` uses)
 *   parses it; parameters are prepared by `pg`'s own `prepareValue`.
 * - `LISTEN` subscribes through PGlite's `listen()` and emits `notification` as `pg` does.
 *
 * Only PGlite's `query` and `exec` are used, under this file's own lock; never its
 * `transaction()` or `runExclusive()`.
 */
import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { PGlite, Results } from '@electric-sql/pglite';

/** The repo root: the first folder up from this file (or its bundle) holding the server's pg. */
function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(dir, 'apps/server/node_modules/pg/package.json'))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error('pg-on-pglite: could not find apps/server/node_modules/pg');
    dir = up;
  }
}
// The real path: pnpm links pg, and its own dependencies sit beside the real folder only.
const requireFromPg = createRequire(
  realpathSync(join(repoRoot(), 'apps/server/node_modules/pg/package.json'))
);
// `pg`'s own pieces, so types and parameters behave byte for byte as they do on Postgres.
const pgTypes = requireFromPg('pg-types') as {
  getTypeParser(oid: number, format?: 'text'): (value: string) => unknown;
};
const pgUtils = requireFromPg('./lib/utils.js') as { prepareValue(value: unknown): unknown };

const TRACE = process.env.PGLITE_TRACE_LOG;
let traceSeq = 0;
/** Append one line to the trace file, when PGLITE_TRACE_LOG names one (debugging only). */
function trace(event: string, detail = ''): void {
  if (!TRACE) return;
  traceSeq += 1;
  appendFileSync(
    TRACE,
    `${Date.now()} ${traceSeq} ${event} ${detail.replace(/\s+/g, ' ').slice(0, 160)}\n`
  );
}

/** How long a caller may wait for the one session before it is called a second-connection need. */
export const WAIT_LIMIT_MS = Number(process.env.PGLITE_WAIT_LIMIT_MS ?? 10_000);

/** Thrown when a caller waited past {@link WAIT_LIMIT_MS} for the single session. */
export class SecondConnectionError extends Error {
  /** Where the waiting call came from. */
  readonly waiterStack: string;
  /** Where the call that holds the session came from. */
  readonly holderStack: string;
  constructor(waiterStack: string, holderStack: string, waitedMs: number) {
    super(
      `pg-on-pglite: waited ${waitedMs} ms for the one session.\n--- waiter ---\n${waiterStack}\n--- holder ---\n${holderStack}`
    );
    this.name = 'SecondConnectionError';
    this.waiterStack = waiterStack;
    this.holderStack = holderStack;
  }
}

interface Waiter {
  stack: string;
  resolve: (lease: Lease) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  since: number;
}

/** A held turn on the session. `release()` hands it on. */
interface Lease {
  release(): Promise<void>;
}

/** Counters the spike reads after a run (waits behind a holder, second-connection errors). */
export interface SessionStats {
  acquisitions: number;
  waits: number;
  maxWaitMs: number;
  secondConnectionErrors: number;
  rolledBackOnRelease: number;
}

class Session {
  readonly db: PGlite;
  private holder: { stack: string; since: number } | null = null;
  private readonly queue: Waiter[] = [];
  readonly stats: SessionStats = {
    acquisitions: 0,
    waits: 0,
    maxWaitMs: 0,
    secondConnectionErrors: 0,
    rolledBackOnRelease: 0,
  };

  constructor(db: PGlite) {
    this.db = db;
  }

  get waiting(): number {
    return this.queue.length;
  }

  get held(): boolean {
    return this.holder !== null;
  }

  acquire(stack: string): Promise<Lease> {
    this.stats.acquisitions += 1;
    trace(
      'acquire',
      `held=${this.holder !== null} queue=${this.queue.length} ${stack.split('\n')[1] ?? ''}`
    );
    if (!this.holder) return Promise.resolve(this.grant(stack));
    this.stats.waits += 1;
    return new Promise<Lease>((resolve, reject) => {
      const since = Date.now();
      const waiter: Waiter = {
        stack,
        since,
        resolve,
        reject,
        timer: setTimeout(() => {
          const at = this.queue.indexOf(waiter);
          if (at >= 0) this.queue.splice(at, 1);
          this.stats.secondConnectionErrors += 1;
          const error = new SecondConnectionError(
            stack,
            this.holder?.stack ?? '(none)',
            Date.now() - since
          );
          recordFinding(error);
          reject(error);
        }, WAIT_LIMIT_MS),
      };
      this.queue.push(waiter);
    });
  }

  private grant(stack: string): Lease {
    this.holder = { stack, since: Date.now() };
    trace('grant', stack.split('\n')[1] ?? '');
    let released = false;
    return {
      release: async () => {
        if (released) return;
        released = true;
        // A holder that left a transaction open would hand it to the next holder. `pg` would have
        // a connection of its own here; on one session, end it and count it.
        if (this.db.isInTransaction()) {
          this.stats.rolledBackOnRelease += 1;
          await this.db.exec('ROLLBACK').catch(() => undefined);
        }
        this.holder = null;
        trace('release', `queue=${this.queue.length}`);
        const next = this.queue.shift();
        if (!next) return;
        clearTimeout(next.timer);
        const waited = Date.now() - next.since;
        if (waited > this.stats.maxWaitMs) this.stats.maxWaitMs = waited;
        next.resolve(this.grant(next.stack));
      },
    };
  }
}

const sessions = new Map<string, Session>();

/** Key a URL by its host and database, so the same store answers every form of its URL. */
function keyOf(url: string | undefined): string {
  if (!url) throw new Error('pg-on-pglite: a Pool or Client was made without a connectionString.');
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port}${parsed.pathname}`;
  } catch {
    return url;
  }
}

/** Make `db` the store behind every Pool and Client for `url`. Only the spike entry closes it. */
export function registerStore(url: string, db: PGlite): void {
  // PGlite parses some types itself; hand every value back as text so pg-types parses it as pg
  // would. Array parsers are added after the first query, so this runs after PGlite is ready.
  for (const oid of Object.keys(db.parsers)) db.parsers[oid] = (value: string) => value;
  // With no serializer, PGlite sends `value.toString()`: the prepared text pg would send.
  db.serializers = {};
  sessions.set(keyOf(url), new Session(db));
}

/** Forget the store for `url` (the caller closes the PGlite instance). */
export function unregisterStore(url: string): void {
  sessions.delete(keyOf(url));
}

/** The counters of the store behind `url`. */
export function sessionStats(url: string): SessionStats {
  return { ...sessionFor(url).stats };
}

function sessionFor(url: string | undefined): Session {
  const session = sessions.get(keyOf(url));
  if (!session) throw new Error(`pg-on-pglite: no store registered for ${url}`);
  return session;
}

function recordFinding(error: SecondConnectionError): void {
  const file = process.env.PGLITE_FINDINGS_LOG;
  const line = JSON.stringify({
    at: new Date().toISOString(),
    waiter: error.waiterStack,
    holder: error.holderStack,
  });
  if (file) appendFileSync(file, `${line}\n`);
  else console.error(`[pg-on-pglite] second connection needed: ${line}`);
}

function callerStack(): string {
  const stack = new Error().stack ?? '';
  return stack.split('\n').slice(2, 14).join('\n');
}

/** pg's result shape. */
export interface QueryResult<R = Record<string, unknown>> {
  command: string;
  rowCount: number | null;
  rows: R[];
  fields: Array<{ name: string; dataTypeID: number }>;
  oid: number | null;
}

type QueryArgs = [
  textOrConfig: string | { text: string; values?: unknown[]; rowMode?: 'array' },
  valuesOrCallback?: unknown[] | ((error: Error | null, result?: unknown) => void),
  callback?: (error: Error | null, result?: unknown) => void,
];

function readArgs(args: QueryArgs): {
  text: string;
  values: unknown[] | undefined;
  rowMode: 'array' | undefined;
  callback: ((error: Error | null, result?: unknown) => void) | undefined;
} {
  const [first, second, third] = args;
  const config = typeof first === 'string' ? { text: first } : first;
  const values = Array.isArray(second) ? second : config.values;
  const callback = typeof second === 'function' ? second : third;
  const rowMode = typeof first === 'string' ? undefined : first.rowMode;
  return { text: config.text, values, rowMode, callback };
}

function shape(result: Results, rowMode: 'array' | undefined): QueryResult {
  const parsers = result.fields.map((field) => pgTypes.getTypeParser(field.dataTypeID, 'text'));
  const rows = (result.rows as Array<Record<string, unknown>>).map((row) => {
    const values = result.fields.map((field, index) => {
      const raw = row[field.name];
      return raw === null || raw === undefined ? null : parsers[index](raw as string);
    });
    if (rowMode === 'array') return values as unknown as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    result.fields.forEach((field, index) => {
      out[field.name] = values[index];
    });
    return out;
  });
  const command = (result as Results & { command?: string }).command ?? '';
  const counted = (result as Results & { rowCount?: number }).rowCount;
  return {
    command,
    rowCount: counted ?? (command === 'SELECT' ? rows.length : null),
    rows,
    fields: result.fields.map((field) => ({ name: field.name, dataTypeID: field.dataTypeID })),
    oid: null,
  };
}

/**
 * Run one query on the session. The caller holds the lease. No parameters: `exec()`, with a list
 * back when there is more than one result, as pg's simple protocol. Parameters: `query()`.
 */
async function run(
  db: PGlite,
  text: string,
  values: unknown[] | undefined,
  rowMode: 'array' | undefined
): Promise<QueryResult | QueryResult[]> {
  trace('query', text);
  let out: QueryResult | QueryResult[] | undefined;
  try {
    out = await runInner(db, text, values, rowMode);
    return out;
  } finally {
    const shape = Array.isArray(out)
      ? `results=${out.length}`
      : `rows=${out?.rows.length ?? 'err'}`;
    trace('done', `${shape} inTx=${db.isInTransaction()} ${text.slice(0, 40)}`);
  }
}

async function runInner(
  db: PGlite,
  text: string,
  values: unknown[] | undefined,
  rowMode: 'array' | undefined
): Promise<QueryResult | QueryResult[]> {
  // PGlite reuses column names as object keys; duplicate names would collapse, so read arrays
  // first when a caller asked for arrays.
  const options = rowMode === 'array' ? { rowMode: 'array' as const } : undefined;
  if (!values || values.length === 0) {
    const results = await db.exec(text, options);
    if (text.trim()) results.forEach((result) => assertAnswered(result, text));
    const shaped = results.map((result) => shapeAny(result, rowMode));
    return shaped.length === 1 ? shaped[0] : shaped;
  }
  const prepared = values.map((value) => {
    const out = pgUtils.prepareValue(value);
    // pg sends a Buffer as binary bytea; text `\x…` is the same value.
    return Buffer.isBuffer(out) ? `\\x${out.toString('hex')}` : out;
  });
  const answered = await db.query(text, prepared, options);
  assertAnswered(answered, text);
  return shapeAny(answered, rowMode);
}

/**
 * PGlite answers a statement it never ran (its backend stopped) with a bare
 * `{affectedRows, rows: [], fields: []}` and no `command`. pg would raise; so does this.
 */
function assertAnswered(result: Results, text: string): void {
  if ((result as Results & { command?: string }).command === undefined)
    throw new Error(`pg-on-pglite: PGlite answered nothing for: ${text.slice(0, 80)}`);
}

function shapeAny(result: Results, rowMode: 'array' | undefined): QueryResult {
  if (rowMode !== 'array') return shape(result, undefined);
  const parsers = result.fields.map((field) => pgTypes.getTypeParser(field.dataTypeID, 'text'));
  const rows = (result.rows as unknown as unknown[][]).map((row) =>
    row.map((raw, index) => (raw === null ? null : parsers[index](raw as string)))
  );
  const command = (result as Results & { command?: string }).command ?? '';
  return {
    command,
    rowCount: (result as Results & { rowCount?: number }).rowCount ?? rows.length,
    rows: rows as unknown as Array<Record<string, unknown>>,
    fields: result.fields.map((field) => ({ name: field.name, dataTypeID: field.dataTypeID })),
    oid: null,
  };
}

function settle<T>(
  promise: Promise<T>,
  callback: ((error: Error | null, result?: unknown) => void) | undefined
): Promise<T> | undefined {
  if (!callback) return promise;
  promise.then(
    (result) => callback(null, result),
    (error: Error) => callback(error)
  );
  return undefined;
}

/** One serial chain per client, as pg queues a client's queries. */
class Chain {
  private tail: Promise<unknown> = Promise.resolve();
  next<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work, work);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

/** A client lent by {@link Pool.connect}; it holds the session until `release()`. */
export class PoolClient extends EventEmitter {
  private readonly session: Session;
  private readonly lease: Lease;
  private readonly pool: Pool;
  private readonly chain = new Chain();
  private released = false;

  constructor(session: Session, lease: Lease, pool: Pool) {
    super();
    this.session = session;
    this.lease = lease;
    this.pool = pool;
  }

  query(...args: QueryArgs): Promise<QueryResult | QueryResult[]> | undefined {
    const { text, values, rowMode, callback } = readArgs(args);
    if (this.released) return settle(Promise.reject(new Error('Client was released')), callback);
    return settle(
      this.chain.next(() => run(this.session.db, text, values, rowMode)),
      callback
    );
  }

  release(_error?: Error | boolean): void {
    if (this.released) return;
    this.released = true;
    this.pool.leased -= 1;
    void this.chain.next(() => this.lease.release());
  }
}

/** pg's Pool, over the one session. */
export class Pool extends EventEmitter {
  readonly options: Record<string, unknown>;
  private readonly url: string;
  ended = false;
  ending = false;
  /** Clients of this pool that hold the session now. */
  leased = 0;
  private asking = 0;

  constructor(config: { connectionString?: string } & Record<string, unknown> = {}) {
    super();
    this.options = { ...config };
    this.url = config.connectionString ?? process.env.DATABASE_URL ?? '';
    // Resolve now, so a missing store fails where the pool is made.
    sessionFor(this.url);
  }

  private get session(): Session {
    return sessionFor(this.url);
  }

  get totalCount(): number {
    return this.leased;
  }

  get idleCount(): number {
    return 0;
  }

  get waitingCount(): number {
    return this.asking;
  }

  async connect(): Promise<PoolClient>;
  connect(callback: (error: Error | null, client?: PoolClient, done?: () => void) => void): void;
  connect(
    callback?: (error: Error | null, client?: PoolClient, done?: () => void) => void
  ): Promise<PoolClient> | void {
    const work = (async () => {
      if (this.ended) throw new Error('Cannot use a pool after calling end on the pool');
      const session = this.session;
      this.asking += 1;
      let lease: Lease;
      try {
        lease = await session.acquire(callerStack());
      } finally {
        this.asking -= 1;
      }
      this.leased += 1;
      const client = new PoolClient(session, lease, this);
      this.emit('connect', client);
      this.emit('acquire', client);
      return client;
    })();
    if (!callback) return work;
    work.then(
      (client) => callback(null, client, () => client.release()),
      (error: Error) => callback(error)
    );
  }

  query(...args: QueryArgs): Promise<QueryResult | QueryResult[]> | undefined {
    const { text, values, rowMode, callback } = readArgs(args);
    const exact = (async () => {
      const client = await this.connect();
      try {
        return (await client.query(values === undefined ? text : { text, values, rowMode })) as
          QueryResult | QueryResult[];
      } finally {
        client.release();
      }
    })();
    return settle(exact, callback);
  }

  async end(): Promise<void> {
    // Ending a pool never closes the store: migrate() ends its own pool.
    this.ending = true;
    this.ended = true;
    this.emit('end');
  }
}

/** pg's Client: a connection of its own, which here is a turn on the one session. */
export class Client extends EventEmitter {
  private readonly url: string;
  private readonly chain = new Chain();
  private lease: Lease | null = null;
  private inBlock = false;
  private listening = new Map<string, () => Promise<void>>();
  private ended = false;
  readonly processID = 0;
  /** The listener cuts this on a failed ping; here it just ends the client. */
  readonly connection = {
    stream: {
      destroy: () => {
        void this.end();
      },
    },
  };

  constructor(config: string | ({ connectionString?: string } & Record<string, unknown>) = {}) {
    super();
    this.url = typeof config === 'string' ? config : (config.connectionString ?? '');
  }

  async connect(): Promise<void> {
    sessionFor(this.url);
  }

  query(...args: QueryArgs): Promise<QueryResult | QueryResult[]> | undefined {
    const { text, values, rowMode, callback } = readArgs(args);
    return settle(
      this.chain.next(() => this.runOne(text, values, rowMode)),
      callback
    );
  }

  private async runOne(
    text: string,
    values: unknown[] | undefined,
    rowMode: 'array' | undefined
  ): Promise<QueryResult | QueryResult[]> {
    if (this.ended) throw new Error('Client was closed and is not queryable');
    const trimmed = text.trim().replace(/;$/, '').trim();
    // The listener's ping: answer without the session, so a busy session cannot fail readiness.
    if (this.listening.size > 0 && /^select 1$/i.test(trimmed)) {
      return { command: 'SELECT', rowCount: 1, rows: [{ '?column?': 1 }], fields: [], oid: null };
    }
    const session = sessionFor(this.url);
    const listen = /^listen\s+("?)([A-Za-z0-9_]+)\1$/i.exec(trimmed);
    const unlisten = /^unlisten\s+("?)([A-Za-z0-9_*]+)\1$/i.exec(trimmed);
    const lease = this.lease ?? (await session.acquire(callerStack()));
    try {
      if (listen) {
        const channel = listen[2];
        if (!this.listening.has(channel)) {
          const stop = await session.db.listen(channel, (payload) => {
            this.emit('notification', { channel, payload, processId: 0 });
          });
          this.listening.set(channel, stop);
        }
        return { command: 'LISTEN', rowCount: null, rows: [], fields: [], oid: null };
      }
      if (unlisten) {
        for (const [channel, stop] of this.listening) {
          if (unlisten[2] === '*' || unlisten[2] === channel) {
            await stop();
            this.listening.delete(channel);
          }
        }
        return { command: 'UNLISTEN', rowCount: null, rows: [], fields: [], oid: null };
      }
      if (/^(begin|start transaction)\b/i.test(trimmed)) this.inBlock = true;
      const result = await run(session.db, text, values, rowMode);
      if (/^(commit|rollback|end|abort)\b/i.test(trimmed)) this.inBlock = false;
      return result;
    } finally {
      if (this.inBlock) this.lease = lease;
      else {
        this.lease = null;
        await lease.release();
      }
    }
  }

  async end(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    await this.chain.next(async () => {
      const stops = [...this.listening.values()];
      this.listening.clear();
      for (const stop of stops) await stop().catch(() => undefined);
      if (this.lease) {
        await this.lease.release();
        this.lease = null;
      }
    });
    this.emit('end');
  }
}

/** pg's `types` export, for code that reads parsers from it. */
export const types = pgTypes;

export default { Pool, Client, types };
