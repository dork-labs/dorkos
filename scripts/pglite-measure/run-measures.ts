/**
 * Part 2's warm numbers (brief section 6): start, memory and write speed, for the three shapes in
 * turn (today, pglite-only, pglite-space, and round again), five rounds.
 *
 * Before every run: restore the seeded homes from their clean copies and wait while the
 * one-minute load is over 4. Each run: start the bundle and time it to ready; read resident
 * memory 30 s after start and at 5 minutes idle; for `today` and `pglite-space`, run the write
 * test and read memory again; stop by PID. Then check every post of the write test is in the
 * store. Every raw value goes to one JSON lines file.
 *
 *   tsx run-measures.ts <work-folder> <results.jsonl> [rounds] [shapes] [idle-ms]
 *
 * The orchestrator runs from tsx; the timed process is always the built bundle.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, loadavg } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { residentMb, runFolders, startShape, type Shape, type StartedShape } from './shapes.ts';

const requireFromDb = createRequire(new URL('../../packages/db/package.json', import.meta.url));
const CLEAN = join(homedir(), '.pglite-measure/clean');
const PORT = 7740;
const SPACE_PORT = 7741;
const WRITERS = 20;

const [work, results, roundsArg, shapesArg, idleArg] = process.argv.slice(2);
if (!work || !results)
  throw new Error('usage: run-measures.ts <work> <results.jsonl> [rounds] [shapes] [idle-ms]');
const rounds = Number(roundsArg ?? 5);
const shapes = (shapesArg ?? 'today,pglite-only,pglite-space').split(',') as Shape[];
const idleMs = Number(idleArg ?? 300_000);

const todaySeed = JSON.parse(readFileSync(join(CLEAN, 'today/seed-summary.json'), 'utf8')) as {
  rooms: string[];
};
const pgliteSeed = JSON.parse(readFileSync(join(CLEAN, 'pglite/seed-summary.json'), 'utf8')) as {
  fixture: { communityId: string; writers: Array<{ agentId: string; token: string }> };
  channels: string[];
};

function write(line: Record<string, unknown>): void {
  appendFileSync(results, `${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The brief's limit is 4. A practice run may raise it; a practice run's numbers do not count. */
const MAX_LOAD = Number(process.env.PGLITE_MAX_LOAD ?? 4);

/** Ops' limits (2026-11-28): the whole job in 180 min, pauses included; no pause over 20 min. */
const WALL_LIMIT_MS = Number(process.env.PGLITE_WALL_LIMIT_MS ?? 180 * 60_000);
const PAUSE_LIMIT_MS = Number(process.env.PGLITE_PAUSE_LIMIT_MS ?? 20 * 60_000);
const jobStarted = Date.now();

/** Stop the job, say which runs finished, and let the gate's slot go. */
class GiveUp extends Error {}

async function quiet(): Promise<number> {
  const pauseStarted = Date.now();
  for (;;) {
    const load = loadavg()[0];
    if (load <= MAX_LOAD) return load;
    if (Date.now() - pauseStarted > PAUSE_LIMIT_MS)
      throw new GiveUp(
        `paused ${Math.round((Date.now() - pauseStarted) / 60_000)} min for load (now ${load.toFixed(1)})`
      );
    if (Date.now() - jobStarted > WALL_LIMIT_MS) throw new GiveUp('the 180-minute limit');
    write({ kind: 'waiting-for-load', load });
    await sleep(15_000);
  }
}

/** Runs already in the results file, so a rerun picks up only the missing ones. */
function finishedRuns(): Set<string> {
  const done = new Set<string>();
  let text = '';
  try {
    text = readFileSync(results, 'utf8');
  } catch {
    return done;
  }
  for (const line of text.split('\n').filter(Boolean)) {
    const row = JSON.parse(line) as {
      kind?: string;
      practice?: boolean;
      round?: number;
      shape?: string;
    };
    if (row.kind === 'run' && !row.practice) done.add(`${row.round}:${row.shape}`);
  }
  return done;
}

/** Restore the clean copies (APFS clones) into a fresh run folder. */
function restore(shape: Shape): ReturnType<typeof runFolders> {
  const root = join(work, 'run');
  rmSync(root, { recursive: true, force: true });
  execFileSync('cp', ['-cR', join(CLEAN, 'today'), root]);
  if (shape !== 'today') execFileSync('cp', ['-cR', join(CLEAN, 'pglite/pg'), join(root, 'pg')]);
  return runFolders(root);
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

function summary(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b);
  return {
    n: sorted.length,
    median: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1],
  };
}

/** One write leg's single post. Node's fetch keeps connections alive on both legs. */
function poster(started: StartedShape): (writer: number, n: number) => Promise<number> {
  if (started.shape === 'today') {
    return async (writer, n) => {
      const room = todaySeed.rooms[writer % todaySeed.rooms.length];
      const response = await fetch(`${started.baseUrl}/api/rooms/${room}/entries`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `write-test ${n}` }),
      });
      await response.arrayBuffer();
      return response.status;
    };
  }
  const { fixture, channels } = pgliteSeed;
  return async (writer, n) => {
    const response = await fetch(
      `${started.spaceUrl}/api/v1/channels/${channels[writer % channels.length]}/entries`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${fixture.writers[writer].token}`,
        },
        body: JSON.stringify({ text: `write-test ${n}`, idempotencyKey: `wt-${n}` }),
      }
    );
    await response.arrayBuffer();
    return response.status;
  };
}

/** 1,000 in a row (writers take turns), then 50 rounds of 20 at once. */
async function writeTest(started: StartedShape) {
  const post = poster(started);
  const ok = started.shape === 'today' ? 202 : 201;
  const failures: number[] = [];
  const timeOne = async (writer: number, n: number) => {
    const t = performance.now();
    const status = await post(writer, n);
    if (status !== ok) failures.push(status);
    return performance.now() - t;
  };
  const sequential: number[] = [];
  for (let n = 0; n < 1_000; n += 1) sequential.push(await timeOne(n % WRITERS, n));
  const concurrent: number[] = [];
  for (let round = 0; round < 50; round += 1) {
    const batch = await Promise.all(
      Array.from({ length: WRITERS }, (_, w) => timeOne(w, 1_000 + round * WRITERS + w))
    );
    concurrent.push(...batch);
  }
  return { sequential, concurrent, failures };
}

/** Count the write test's posts in the stopped store. */
async function postsInStore(shape: Shape, folders: ReturnType<typeof runFolders>): Promise<number> {
  if (shape === 'today') {
    const Database = requireFromDb('better-sqlite3');
    const db = new Database(join(folders.dorkHome, 'dork.db'), { readonly: true });
    const row = db
      // The body is stored as JSON: {"text":"write-test N"}.
      .prepare(`SELECT count(*) AS n FROM room_entries WHERE body LIKE '%"write-test %'`)
      .get() as { n: number };
    db.close();
    return row.n;
  }
  const db = await PGlite.create(folders.store);
  const row = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM entries WHERE text LIKE 'write-test %'"
  );
  await db.close();
  return row.rows[0].n;
}

function checkpointLines(log: string, since: number) {
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('[pglite-measure] checkpoint '))
    .map(
      (line) =>
        JSON.parse(line.slice('[pglite-measure] checkpoint '.length)) as {
          at: number;
          ms: number;
          longestGapMs: number;
        }
    )
    .filter((line) => line.at >= since);
}

const done = finishedRuns();
const ran: string[] = [];
let stopped: string | undefined;
try {
  for (let round = 1; round <= rounds; round += 1) {
    for (const shape of shapes) {
      if (done.has(`${round}:${shape}`)) continue;
      // A run takes about seven minutes; never start one that would end past the limit.
      if (Date.now() - jobStarted + idleMs + 120_000 > WALL_LIMIT_MS)
        throw new GiveUp('the 180-minute limit');
      const load = await quiet();
      const folders = restore(shape);
      const log = join(work, `server-${shape}-r${round}.log`);
      rmSync(log, { force: true });
      const started = await startShape({ shape, folders, port: PORT, spacePort: SPACE_PORT, log });
      const t0 = Date.now();
      try {
        await sleep(Math.max(0, 30_000 - (Date.now() - t0)));
        const rss30s = await residentMb(started.pid);
        await sleep(Math.max(0, idleMs - (Date.now() - t0)));
        const rssIdle = await residentMb(started.pid);
        let written: Awaited<ReturnType<typeof writeTest>> | undefined;
        let rssAfterWrite: number | undefined;
        const writeStarted = Date.now();
        if (shape !== 'pglite-only') {
          written = await writeTest(started);
          rssAfterWrite = await residentMb(started.pid);
        }
        await started.stop();
        const inStore = written ? await postsInStore(shape, folders) : undefined;
        const checkpoints = shape === 'today' ? [] : checkpointLines(log, writeStarted);
        write({
          kind: 'run',
          practice: MAX_LOAD !== 4,
          round,
          shape,
          load,
          loadAtEnd: loadavg()[0],
          node: process.version,
          readyMs: started.readyMs,
          rss30s,
          rssIdle,
          rssAfterWrite,
          write: written && {
            sequential: summary(written.sequential),
            concurrent: summary(written.concurrent),
            failures: written.failures.length,
            inStore,
            expected: 2_000,
            raw: { sequential: written.sequential, concurrent: written.concurrent },
          },
          checkpointsDuringWrite: checkpoints,
        });
        ran.push(`${round}:${shape}`);
        console.log(
          `[run-measures] round ${round} ${shape}: ready ${Math.round(started.readyMs)} ms, idle ${Math.round(rssIdle)} MB`
        );
      } finally {
        await started.stop();
      }
    }
  }
} catch (error) {
  if (!(error instanceof GiveUp)) throw error;
  stopped = error.message;
}
const all = finishedRuns();
const missing: string[] = [];
for (let round = 1; round <= rounds; round += 1)
  for (const shape of shapes) if (!all.has(`${round}:${shape}`)) missing.push(`${round}:${shape}`);
write({
  kind: 'job-end',
  node: process.version,
  stopped: stopped ?? null,
  ranNow: ran,
  missing,
  minutes: Math.round((Date.now() - jobStarted) / 60_000),
});
console.log(
  stopped
    ? `[run-measures] stopped early (${stopped}). Missing: ${missing.join(' ') || 'none'}. Run the same command again to do only those.`
    : `[run-measures] all runs done. Missing: ${missing.join(' ') || 'none'}.`
);
if (stopped) process.exitCode = 3;
