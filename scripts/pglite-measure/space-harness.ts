/**
 * Boot the whole space app on one backend: real Postgres 17 (the spike's container) or PGlite
 * through the `pg` stand-in. The same tests and timed runs use it on both.
 *
 * Which `pg` the space code gets is decided outside this file: the vitest config and the bundle
 * resolve `pg` to `pg-on-pglite.ts` on the PGlite backend, and to the real driver otherwise.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';
import {
  COMMUNITY_TEST_RUNTIME_ACKNOWLEDGEMENT_PHRASE,
  parseConfig,
} from '../../apps/server/src/services/spaces/config.ts';
import {
  createSpaceServer,
  type SpaceServer,
} from '../../apps/server/src/services/spaces/startup/space-server.ts';
import { registerStore, unregisterStore } from './pg-on-pglite.ts';
import {
  CHECKPOINT_EVERY_MS,
  openStore,
  type DurabilityReport,
  type SyncSetting,
} from './store.ts';

/** Which store the space app runs on. */
export type Backend = 'postgres' | 'pglite';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
/** The space migrations, passed to createSpaceServer as the brief asks. */
export const MIGRATIONS_DIR = join(ROOT, 'apps/space/migrations/');
/** The PGlite URL the stand-in maps to the store. Any `postgres` URL works; this one is fixed. */
export const PGLITE_URL = 'postgres://pglite@pglite.invalid:5432/space';
/** The spike's Postgres 17 container (made by the builder; removed at the end). */
export const POSTGRES_ADMIN_URL =
  process.env.PGLITE_MEASURE_PG_URL ?? 'postgres://postgres:measure@127.0.0.1:55432/postgres';

/** A booted space app. */
export interface RunningSpace {
  backend: Backend;
  baseUrl: string;
  databaseUrl: string;
  /** A pool on the same store, for checks the tests make directly. */
  pool: Pool;
  /** PGlite only: the instance, for a backup. */
  db?: PGlite;
  durability?: DurabilityReport;
  stop(): Promise<void>;
}

/** Options for {@link startSpace}. */
export interface StartSpaceOptions {
  backend: Backend;
  port: number;
  /** PGlite: the data folder (made when missing). Postgres: ignored, a fresh database is made. */
  folder?: string;
  setting?: SyncSetting;
  /** Extra settings for the space config. */
  env?: Record<string, string>;
}

/** A fresh database on the Postgres container, migrated by the space app's own boot. */
async function freshPostgresDatabase(): Promise<string> {
  const admin = new Pool({ connectionString: POSTGRES_ADMIN_URL });
  const name = `measure_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(POSTGRES_ADMIN_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

/** Boot the space app, with its notice self-test, on one backend. */
export async function startSpace(options: StartSpaceOptions): Promise<RunningSpace> {
  const scratch = mkdtempSync(join(tmpdir(), 'pglite-measure-space-'));
  const webDir = join(scratch, 'web');
  mkdirSync(webDir, { recursive: true });
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>stub</title>');
  const storage = join(scratch, 'storage');
  mkdirSync(storage, { recursive: true });

  let databaseUrl: string;
  let db: PGlite | undefined;
  let durability: DurabilityReport | undefined;
  if (options.backend === 'pglite') {
    const folder = options.folder ?? join(scratch, 'pgdata');
    const opened = await openStore(folder, options.setting ?? 'E');
    db = opened.db;
    durability = opened.report;
    databaseUrl = PGLITE_URL;
    registerStore(databaseUrl, db);
  } else {
    databaseUrl = await freshPostgresDatabase();
  }

  const env: Record<string, string> = {
    COMMUNITY_DATABASE_URL: databaseUrl,
    COMMUNITY_AUTH_SECRET: 'maya-acme-auth-secret-0123456789abcdef',
    COMMUNITY_INVITE_SECRET: 'maya-acme-invite-secret-0123456789abcdef',
    COMMUNITY_BOOTSTRAP_SECRET: 'maya-acme-bootstrap-secret-0123456789abcd',
    COMMUNITY_PUBLIC_URL: `http://127.0.0.1:${options.port}`,
    COMMUNITY_STORAGE_PATH: storage,
    COMMUNITY_PORT: String(options.port),
    COMMUNITY_TEST_RUNTIME: 'true',
    COMMUNITY_TEST_RUNTIME_ACKNOWLEDGEMENT: COMMUNITY_TEST_RUNTIME_ACKNOWLEDGEMENT_PHRASE,
    COMMUNITY_POSTS_PER_TEN_MINUTES: '1000',
    ...options.env,
  };
  const space: SpaceServer = createSpaceServer({
    config: parseConfig(env),
    env,
    migrationsDir: MIGRATIONS_DIR,
    webDir,
    paidDecisionsArmed: false,
  });
  await space.start();
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  // Setting E syncs only at checkpoints, and single-user PGlite runs none of its own.
  const checkpoints =
    options.backend === 'pglite' && (options.setting ?? 'E') === 'E'
      ? setInterval(() => {
          void pool.query('CHECKPOINT').catch((error: Error) => {
            console.error('[pglite-measure] timed CHECKPOINT failed', error.message);
          });
        }, CHECKPOINT_EVERY_MS)
      : undefined;
  checkpoints?.unref();
  return {
    backend: options.backend,
    baseUrl: `http://127.0.0.1:${options.port}`,
    databaseUrl,
    pool,
    db,
    durability,
    async stop() {
      if (checkpoints) clearInterval(checkpoints);
      await space.stop();
      await pool.end();
      if (db) {
        unregisterStore(databaseUrl);
        await db.close();
      }
    },
  };
}

/** A seeded community with writers, made by the test route `/api/test/load-fixture`. */
export interface Fixture {
  communityId: string;
  channelId: string;
  writers: Array<{ agentId: string; token: string }>;
}

/** Make one community, one channel and `writers` agents, each with its own owner. */
export async function loadFixture(space: RunningSpace, writers: number): Promise<Fixture> {
  const response = await fetch(`${space.baseUrl}/api/test/load-fixture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      communityName: 'Acme',
      channelName: 'general',
      readerCount: 0,
      writerCount: writers,
    }),
  });
  if (response.status !== 201)
    throw new Error(`load-fixture answered ${response.status}: ${await response.text()}`);
  return (await response.json()) as Fixture;
}

/** Add a channel every fixture writer may post in. */
export async function addChannel(space: RunningSpace, fixture: Fixture, name: string) {
  const channel = await space.pool.query<{ id: string }>(
    `INSERT INTO channels(community_id,name,visibility) VALUES($1,$2,'public') RETURNING id`,
    [fixture.communityId, name]
  );
  const channelId = channel.rows[0].id;
  await space.pool.query(
    `INSERT INTO channel_members(channel_id,member_id,community_id)
     SELECT $1, id, community_id FROM members WHERE community_id=$2`,
    [channelId, fixture.communityId]
  );
  await space.pool.query(
    `INSERT INTO agent_channel_members(community_id,channel_id,agent_id)
     SELECT $1,$2,agent_id FROM unnest($3::uuid[]) AS t(agent_id)`,
    [fixture.communityId, channelId, fixture.writers.map((writer) => writer.agentId)]
  );
  return channelId;
}

/** Post one entry as `token`. Resolves with the status and the parsed body. */
export async function post(
  space: RunningSpace,
  fixture: Fixture,
  channelId: string,
  token: string,
  text: string
): Promise<{ status: number; body: { seq?: string | number; id?: string } }> {
  const response = await fetch(
    `${space.baseUrl}/api/v1/communities/${fixture.communityId}/channels/${channelId}/entries`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ text, idempotencyKey: `m-${Math.random().toString(36).slice(2)}` }),
    }
  );
  const body = (await response.json().catch(() => ({}))) as { seq?: string; id?: string };
  return { status: response.status, body };
}

/** An open live stream on one channel, read frame by frame. */
export interface LiveEvents {
  /** Wait for a frame whose data contains `needle`. */
  waitFor(needle: string, timeoutMs?: number): Promise<string>;
  close(): void;
}

/** Open `GET .../channels/:id/events` as `token`. */
export async function openEvents(
  space: RunningSpace,
  fixture: Fixture,
  channelId: string,
  token: string
): Promise<LiveEvents> {
  const abort = new AbortController();
  const response = await fetch(
    `${space.baseUrl}/api/v1/communities/${fixture.communityId}/channels/${channelId}/events`,
    { headers: { authorization: `Bearer ${token}` }, signal: abort.signal }
  );
  if (!response.ok || !response.body) throw new Error(`events answered ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const frames: string[] = [];
  const waiters: Array<() => void> = [];
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end = buffer.indexOf('\n\n');
        while (end >= 0) {
          frames.push(buffer.slice(0, end));
          buffer = buffer.slice(end + 2);
          end = buffer.indexOf('\n\n');
        }
        waiters.splice(0).forEach((wake) => wake());
      }
    } catch {
      // closed
    }
  })();
  return {
    async waitFor(needle, timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const hit = frames.find((frame) => frame.includes(needle));
        if (hit) return hit;
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`no live frame with ${needle} in ${timeoutMs} ms`);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, left);
          waiters.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    },
    close() {
      abort.abort();
    },
  };
}
