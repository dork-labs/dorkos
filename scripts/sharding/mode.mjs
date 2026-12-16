import { readFileSync } from 'node:fs';
import { readDurations, WARN_AGE_MS } from './balance.ts';

// Every runner uses the same tested commit time. Hash the resulting mode, not
// that per-commit timestamp: unchanged test partitions may still use the cache.
const file = new URL('./durations.json', import.meta.url);
const asOf = Number(process.argv[2]) * 1000;
const durations = readDurations(file, asOf);
console.log(`VITEST_SHARD_MODE=${durations ? 'duration' : 'default'}`);

// Nothing refreshes the snapshot on its own, and past 30 days every shard
// quietly falls back to the hash/count split (ledger 261216-130117). Say so on
// the run, to stderr: stdout is the step's $GITHUB_ENV.
let measuredAt = NaN;
try {
  measuredAt = Date.parse(JSON.parse(readFileSync(file, 'utf8')).measuredAt);
} catch {
  // Unreadable: readDurations already chose the fallback; warn below.
}
const days = Math.floor((asOf - measuredAt) / 86_400_000);
const refresh =
  'Refresh it: node scripts/sharding/refresh.mjs <downloaded vitest-shard-report-* folder> <run id>.';
const why = !Number.isFinite(asOf)
  ? 'no commit time was given'
  : !Number.isFinite(measuredAt)
    ? 'scripts/sharding/durations.json is unreadable'
    : days < 0
      ? 'scripts/sharding/durations.json is newer than this commit'
      : `scripts/sharding/durations.json is ${days} days old`;
if (!durations) {
  console.error(
    `::warning title=Shard timings unused::${why}, so the shards use the hash/count split and run unbalanced. ${refresh}`
  );
} else if (asOf - measuredAt > WARN_AGE_MS) {
  console.error(
    `::warning title=Shard timings ageing::scripts/sharding/durations.json is ${days} days old; past 30 the shards fall back to the hash/count split. ${refresh}`
  );
}
