/**
 * Seed today's store: 50 rooms and 100,000 entries (2,000 in each), into a fresh throwaway home,
 * over the real HTTP routes of the `today` shape, with people only as members (a room with an
 * agent member starts a turn on every post, routes/rooms.ts:342-345). Then stop the server,
 * run ANALYZE and a truncating WAL checkpoint, and check every room's numbers run with no gap.
 *
 *   tsx seed-sqlite.ts <clean-folder> <log>
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { runFolders, startShape } from './shapes.ts';

const ROOMS = 50;
const PER_ROOM = 2_000;
const CONCURRENCY = 8;
const requireFromDb = createRequire(new URL('../../packages/db/package.json', import.meta.url));

const [root, log] = process.argv.slice(2);
if (!root || !log) throw new Error('usage: seed-sqlite.ts <clean-folder> <log>');
const folders = runFolders(root);
const started = Date.now();
const server = await startShape({ shape: 'today', folders, port: 7720, spacePort: 7721, log });

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${server.baseUrl}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
  return JSON.parse(text) as T;
}

const rooms: string[] = [];
try {
  for (let i = 0; i < ROOMS; i += 1) {
    const room = await api<{ id: string }>('POST', '/api/rooms', {
      kind: 'channel',
      title: `Acme room ${i + 1}`,
    });
    rooms.push(room.id);
  }
  const first = await api<{ members?: Array<{ kind?: string }> }>('GET', `/api/rooms/${rooms[0]}`);
  const agents = (first.members ?? []).filter((m) => m.kind === 'agent');
  if (agents.length)
    throw new Error(`A new room has ${agents.length} agent members; seed would start turns`);
  let next = 0;
  const total = ROOMS * PER_ROOM;
  const worker = async () => {
    for (;;) {
      const n = next;
      next += 1;
      if (n >= total) return;
      // Round-robin, so every room fills at the same pace.
      const room = rooms[n % ROOMS];
      await api('POST', `/api/rooms/${room}/entries`, { text: `Maya's Acme note ${n}` });
      if (n % 10_000 === 0) console.log(`[seed-sqlite] ${n} posted, ${Date.now() - started} ms`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
} finally {
  await server.stop();
}
const postedMs = Date.now() - started;

const Database = requireFromDb('better-sqlite3');
const db = new Database(join(folders.dorkHome, 'dork.db'));
db.exec('ANALYZE');
db.pragma('wal_checkpoint(TRUNCATE)');
const problems: string[] = [];
for (const room of rooms) {
  const row = db
    .prepare(
      "SELECT count(*) AS n, min(seq) AS lo, max(seq) AS hi, sum(CASE WHEN body LIKE '%Maya''s Acme note %' THEN 1 ELSE 0 END) AS posts FROM room_entries WHERE room_id=?"
    )
    .get(room) as { n: number; lo: number; hi: number; posts: number };
  if (row.posts !== PER_ROOM) problems.push(`${room}: ${row.posts} posts`);
  if (row.hi - row.lo + 1 !== row.n)
    problems.push(`${room}: numbers ${row.lo}..${row.hi} for ${row.n}`);
}
db.close();
const summary = { rooms: rooms.length, postedMs, totalMs: Date.now() - started, problems };
writeFileSync(join(root, 'seed-summary.json'), JSON.stringify({ ...summary, rooms }, null, 2));
console.log(JSON.stringify(summary));
if (problems.length) process.exit(1);
