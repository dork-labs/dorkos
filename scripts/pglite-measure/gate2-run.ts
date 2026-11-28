/**
 * Drive gate 2 (brief section 7) against the bundled `out/x/gate2.mjs`: set up 20 agents' manifests
 * on disk and in a copy of the seeded PGlite store, then for each leg (file, store) one warm
 * process (100 warm-up reads, 10,000 timed) and five fresh processes for the cold reads (the first
 * read of each of the 20 agents). Prints and writes one JSON summary.
 *
 *   tsx gate2-run.ts <work-folder> <results.json>
 */
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { homedir, loadavg } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLE = fileURLToPath(new URL('./out/x/gate2.mjs', import.meta.url));
const [work, results] = process.argv.slice(2);
if (!work || !results) throw new Error('usage: gate2-run.ts <work> <results.json>');

// The same quiet rule as the warm runs: load 4 or under, a pause of 20 minutes at most.
const MAX_LOAD = Number(process.env.PGLITE_MAX_LOAD ?? 4);
const pauseStarted = Date.now();
while (loadavg()[0] > MAX_LOAD) {
  if (Date.now() - pauseStarted > 20 * 60_000) {
    console.log(`[gate2] gave up: load ${loadavg()[0].toFixed(1)} for 20 minutes`);
    process.exit(3);
  }
  execFileSync('sleep', ['15']);
}
const loadAtStart = loadavg()[0];
rmSync(work, { recursive: true, force: true });
execFileSync('mkdir', ['-p', work]);
execFileSync('cp', ['-cR', join(homedir(), '.pglite-measure/clean/pglite/pg'), join(work, 'pg')]);

function node(...args: string[]): { times: number[] } & Record<string, unknown> {
  const out = execFileSync(process.execPath, [BUNDLE, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const line = out.trim().split('\n').pop() ?? '{}';
  return JSON.parse(line) as { times: number[] };
}

function stats(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
  return { n: sorted.length, median: at(0.5), p99: at(0.99), max: sorted[sorted.length - 1] };
}

const setup = node('setup', work);
const summary: Record<string, unknown> = {
  setup,
  loadAtStart,
  node: process.version,
  practice: MAX_LOAD !== 4,
};
for (const leg of ['file', 'store']) {
  const warm = node('warm', leg, work).times;
  const cold: number[] = [];
  for (let i = 0; i < 5; i += 1) cold.push(...node('cold', leg, work).times);
  summary[leg] = { warm: stats(warm), cold: stats(cold), raw: { cold } };
}
const file = summary.file as { warm: ReturnType<typeof stats>; cold: ReturnType<typeof stats> };
const store = summary.store as typeof file;
summary.passes = {
  warmMedian: store.warm.median <= file.warm.median,
  warmP99: store.warm.p99 <= file.warm.p99,
  coldMedian: store.cold.median <= file.cold.median,
  coldP99: store.cold.p99 <= file.cold.p99,
};
summary.loadAtEnd = loadavg()[0];
writeFileSync(results, JSON.stringify(summary, null, 2));
console.log(
  JSON.stringify({
    file: { warm: file.warm, cold: file.cold },
    store: { warm: store.warm, cold: store.cold },
    passes: summary.passes,
  })
);
