/**
 * How the isolation census calls a route and what it checks afterwards: the request itself (with
 * live streams read for a moment), keeping A's callers working as destructive routes end them,
 * and a fingerprint of everything B and C own, so a write that lands in B or C is seen.
 */
import { createHash, randomBytes } from 'node:crypto';
import { responseCookies } from '../bootstrap-test-helper.js';
import { TENANCY_PASSWORD, admit, pairInstall } from '../tenancy-test-harness.js';
import { enrollAgent, seededIds, spacePath, type Caller, type IsolationWorld } from './fixture.js';

/** Long enough for a loaded CI runner; a call that still times out fails the census. */
const REQUEST_MS = 15_000;
const STREAM_MS = 750;

/** What one request carries besides its path: a JSON body, raw bytes, and extra headers. */
export interface Payload {
  body?: unknown;
  raw?: string | Uint8Array<ArrayBuffer>;
  /** Merged over the defaults; an empty value removes that header (e.g. `origin: ''`). */
  headers?: Record<string, string>;
}

async function readFor(response: Response, ms: number): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const deadline = Date.now() + ms;
  let out = '';
  while (Date.now() < deadline) {
    const part = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), deadline - Date.now())),
    ]);
    if (!part || part.done) break;
    out += decoder.decode(part.value, { stream: true });
  }
  await reader.cancel().catch(() => undefined);
  return out;
}

function authHeaders(world: IsolationWorld, caller: Caller): Record<string, string> {
  const headers: Record<string, string> = {};
  if (caller.cookie) headers.cookie = caller.cookie;
  if (caller.bearer) headers.authorization = `Bearer ${caller.bearer}`;
  else headers.origin = world.h.config.publicUrl;
  return headers;
}

/** Send one request as `caller`; the text returned holds the response headers and body. */
export async function send(
  world: IsolationWorld,
  method: string,
  path: string,
  caller: Caller,
  payload: Payload = {}
): Promise<{ status: number | string; text: string }> {
  const headers = authHeaders(world, caller);
  if (payload.body !== undefined && payload.raw === undefined) {
    headers['content-type'] = 'application/json';
  }
  for (const [key, value] of Object.entries(payload.headers ?? {})) {
    if (value === '') delete headers[key];
    else headers[key] = value;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_MS);
  let status: number | string = 'error';
  let text = '';
  try {
    const response = await fetch(`${world.h.baseUrl}${path}`, {
      method,
      headers,
      body:
        payload.raw !== undefined
          ? payload.raw
          : payload.body === undefined
            ? undefined
            : JSON.stringify(payload.body),
      signal: controller.signal,
      redirect: 'manual',
    });
    status = response.status;
    // Headers can carry data too (Location, Content-Disposition).
    text = [...response.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\n');
    if ((response.headers.get('content-type') ?? '').includes('text/event-stream')) {
      text += await readFor(response, STREAM_MS);
      controller.abort();
    } else {
      text += await response.text();
    }
  } catch (error) {
    if (typeof status !== 'number') status = `error:${(error as Error).name}`;
  } finally {
    clearTimeout(timer);
  }
  return { status, text };
}

async function healthy(world: IsolationWorld, caller: Caller): Promise<boolean> {
  if (caller.name === 'none') return true;
  const path = `${spacePath(world.A)}/channels/${world.aChannel}/entries`;
  if ((await send(world, 'GET', path, caller)).status !== 200) return false;
  // A signed-in owner who lost the role would probe owner-only routes as nobody in particular.
  if (caller.name !== 'a-owner') return true;
  const role = await world.h.pool.query<{ role: string }>(
    'SELECT role FROM members WHERE id=$1 AND community_id=$2 AND active',
    [world.ownerMemberId, world.A]
  );
  return role.rows[0]?.role === 'owner';
}

async function signIn(world: IsolationWorld, email: string): Promise<string | undefined> {
  const response = await world.h.call('/api/auth/sign-in/email', {
    body: { email, password: TENANCY_PASSWORD },
  });
  return response.status === 200 ? responseCookies(response) : undefined;
}

let recoveries = 0;

/**
 * Make sure a caller still works: sign in again, re-admit, re-pair or re-enroll when a route the
 * census just called (leave, transfer, revoke) ended it. Returns false when it cannot.
 */
export async function ensure(
  world: IsolationWorld,
  caller: Caller,
  notes: string[]
): Promise<boolean> {
  if (await healthy(world, caller)) return true;
  const { h, A, aChannel, callers } = world;
  notes.push(`recovering ${caller.name}`);
  try {
    if (caller.name === 'a-owner' || caller.name === 'a-member') {
      const cookie = caller.email ? await signIn(world, caller.email) : undefined;
      if (cookie) caller.cookie = cookie;
      if (
        caller.name === 'a-member' &&
        !(await healthy(world, caller)) &&
        (await ensure(world, callers.owner, notes))
      ) {
        const email = `census-member-${randomBytes(3).toString('hex')}@census.test`;
        const fresh = await admit(h, A, callers.owner.cookie!, { name: 'Census Member', email });
        await h.call(`${spacePath(A)}/channels/${aChannel}/join`, {
          cookie: fresh.cookie,
          body: {},
        });
        Object.assign(caller, { cookie: fresh.cookie, email });
      }
    } else if (caller.name === 'a-grant') {
      if (await ensure(world, callers.member, notes)) {
        caller.bearer = await pairInstall(
          h,
          A,
          callers.member.cookie!,
          undefined,
          `Census ${++recoveries}`
        );
      }
    } else if (caller.name === 'a-agent') {
      if (
        (await ensure(world, callers.grant, notes)) &&
        (await ensure(world, callers.member, notes))
      ) {
        // A fresh local id each time: the old one may still be enrolled.
        const { token } = await enrollAgent(
          h,
          A,
          callers.grant.bearer!,
          callers.member.cookie!,
          aChannel,
          `census-agent-${++recoveries}`,
          `Census Agent ${recoveries}`
        );
        caller.bearer = token;
      }
    }
  } catch (error) {
    notes.push(`recover ${caller.name} failed: ${String(error).slice(0, 200)}`);
  }
  const ok = await healthy(world, caller);
  if (!ok) notes.push(`could not recover ${caller.name}`);
  return ok;
}

async function blobHash(world: IsolationWorld, key: string): Promise<string> {
  const read = await world.h.blobStore.get(key);
  const hash = createHash('sha256');
  for await (const chunk of read.body) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Everything B and C own, hashed per table, so any write that reaches them shows. */
export interface Fingerprinter {
  take(): Promise<Map<string, string>>;
  /** How many tables and id columns it covers, so a broken walk cannot pass silently. */
  coverage: { tables: number; refTables: number; blobSources: number };
}

const part = (table: string, where: string, label = table) =>
  `SELECT '${label}' AS t, md5(coalesce(string_agg(x::text, ',' ORDER BY x::text), '')) AS h FROM "${table}" x WHERE ${where}`;

/**
 * Build the fingerprint from the live schema, so a table added later is covered without an
 * edit: every table with a `community_id` in B or C; every row anywhere whose `*_id` column names
 * an id seeded in B or C; the accounts and sessions of B's and C's people; and B's and C's blobs.
 */
export async function buildFingerprinter(world: IsolationWorld): Promise<Fingerprinter> {
  const { h, B, C } = world;
  const scope = [B.id, C.id];
  const ids = seededIds(world);
  const { rows } = await h.pool.query<{ table_name: string }>(
    `SELECT DISTINCT table_name FROM information_schema.columns
     WHERE table_schema='public' AND column_name='community_id' ORDER BY 1`
  );
  const parts = rows.map((r) => part(r.table_name, 'community_id::text = ANY($1::text[])'));
  const members = 'SELECT user_id::text FROM members WHERE community_id::text = ANY($1::text[])';
  for (const extra of [
    part('communities', 'id::text = ANY($1::text[])'),
    part('user', `id::text IN (${members})`),
    part('session', `"userId"::text IN (${members})`),
    part('account', `"userId"::text IN (${members})`),
  ]) {
    await h.pool.query(extra, [scope]);
    parts.push(extra);
  }
  const fingerprintSql = parts.join('\nUNION ALL\n');

  const refCols = await h.pool.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema='public' AND column_name LIKE '%\\_id'
       AND data_type IN ('uuid','text','character varying') ORDER BY 1, 2`
  );
  const byTable = new Map<string, string[]>();
  for (const r of refCols.rows) {
    byTable.set(r.table_name, [...(byTable.get(r.table_name) ?? []), r.column_name]);
  }
  const refParts: string[] = [];
  for (const [table, cols] of byTable) {
    const where = cols.map((col) => `x."${col}"::text = ANY($1::text[])`).join(' OR ');
    refParts.push(part(table, where, `ref:${table}`));
  }
  const refSql = refParts.join('\nUNION ALL\n');
  await h.pool.query(refSql, [ids]);

  const blobCols = await h.pool.query<{ table_name: string; column_name: string }>(
    `SELECT c.table_name, c.column_name FROM information_schema.columns c
     WHERE c.table_schema='public' AND c.column_name LIKE '%blob\\_key'
       AND EXISTS (SELECT 1 FROM information_schema.columns k WHERE k.table_schema='public'
                   AND k.table_name=c.table_name AND k.column_name='community_id')`
  );
  const blobParts = blobCols.rows.map(
    (r) =>
      `SELECT x."${r.column_name}"::text AS k FROM "${r.table_name}" x
       WHERE x.community_id::text = ANY($1::text[]) AND x."${r.column_name}" IS NOT NULL`
  );
  blobParts.push(
    `SELECT icon_blob_key::text AS k FROM communities
     WHERE id::text = ANY($1::text[]) AND icon_blob_key IS NOT NULL`
  );
  const blobKeySql = blobParts.join('\nUNION\n');
  await h.pool.query(blobKeySql, [scope]);

  return {
    coverage: { tables: parts.length, refTables: refParts.length, blobSources: blobParts.length },
    async take() {
      const map = new Map<string, string>();
      for (const r of (await h.pool.query<{ t: string; h: string }>(fingerprintSql, [scope])).rows)
        map.set(r.t, r.h);
      for (const r of (await h.pool.query<{ t: string; h: string }>(refSql, [ids])).rows)
        map.set(r.t, r.h);
      // Each B or C file by key, whether it is there, and a hash of its bytes, so a file
      // overwritten under its own key shows too. A store that cannot list fails the census.
      const keys = await h.pool.query<{ k: string }>(blobKeySql, [scope]);
      const present = new Set((await h.blobStore.listNamespace()).keys);
      const files: string[] = [];
      for (const { k } of keys.rows) {
        files.push(`${k}:${present.has(k) ? await blobHash(world, k) : 'absent'}`);
      }
      map.set('blob-store', files.sort().join(','));
      return map;
    },
  };
}

/**
 * A hash of every row in every table with a `community_id` in the given spaces, plus their
 * `communities` rows, per table. Lighter than a {@link Fingerprinter}, for spaces the fixture did
 * not seed (an import's new space) or for one space at a time.
 */
export async function digestSpaces(
  pool: IsolationWorld['h']['pool'],
  spaceIds: string[],
  skip: string[] = []
): Promise<Map<string, string>> {
  const { rows } = await pool.query<{ table_name: string }>(
    `SELECT DISTINCT table_name FROM information_schema.columns
     WHERE table_schema='public' AND column_name='community_id' ORDER BY 1`
  );
  const sql = [
    ...rows
      .filter((r) => !skip.includes(r.table_name))
      .map((r) => part(r.table_name, 'community_id::text = ANY($1::text[])')),
    part('communities', 'id::text = ANY($1::text[])'),
  ].join('\nUNION ALL\n');
  const result = await pool.query<{ t: string; h: string }>(sql, [spaceIds]);
  return new Map(result.rows.map((r) => [r.t, r.h]));
}

/** The fingerprint entries that differ. */
export function changedTables(before: Map<string, string>, after: Map<string, string>): string[] {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].filter((name) => before.get(name) !== after.get(name)).sort();
}
