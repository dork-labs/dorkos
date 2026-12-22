import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Which /compare pages state facts we have not re-checked in a while. The PR
// suite must not read the wall clock (a test that goes red on a date fails
// every PR with no code change), so the age check lives here and runs on a
// schedule: daily-sweep.yml keeps one issue listing the stale pages for
// marketing to re-verify. Never bump lastVerified to quiet it; the page tells
// readers when we last checked.
//
// Plain Node with no install: the scheduled job checks out only this file and
// comparisons.ts, so it reads the data as text. __tests__/comparison-freshness.test.ts
// pins what `--json` reads here to the real catalog, so a reshaped file fails a PR rather
// than silently listing nothing.
//
//   node comparison-freshness.mjs [--today YYYY-MM-DD] [--json]
//
// Default: prints the issue body when any page is stale, nothing otherwise.
// --json: every entry with its age, for the test.

/** How stale a page's facts may get before marketing re-verifies them. */
const MAX_VERIFICATION_AGE_DAYS = 120;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const source = fileURLToPath(
  new URL('../src/layers/features/marketing/lib/comparisons.ts', import.meta.url)
);

function readEntries(text) {
  const start = text.indexOf('export const comparisons');
  if (start < 0) throw new Error('comparisons.ts has no `export const comparisons`');
  const body = text.slice(start);
  // Top-level fields of each entry sit at four spaces.
  const slugs = [...body.matchAll(/^ {4}slug: '([^']+)',$/gm)].map((m) => m[1]);
  const dates = [...body.matchAll(/^ {4}lastVerified: '([^']+)',$/gm)].map((m) => m[1]);
  if (slugs.length === 0 || slugs.length !== dates.length) {
    throw new Error(`read ${slugs.length} slugs but ${dates.length} lastVerified dates`);
  }
  return slugs.map((slug, i) => ({ slug, lastVerified: dates[i] }));
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
}

const today = arg('--today') ?? new Date().toISOString().slice(0, 10);
const now = Date.parse(`${today}T00:00:00Z`);
// Round-trip: Date.parse rolls 2026-02-30 over to March 2 instead of refusing it.
if (Number.isNaN(now) || new Date(now).toISOString().slice(0, 10) !== today) {
  console.error(`--today must be YYYY-MM-DD, got "${today}"`);
  process.exit(2);
}

const entries = readEntries(readFileSync(source, 'utf8')).map((entry) => {
  const ageDays = Math.floor((now - Date.parse(`${entry.lastVerified}T00:00:00Z`)) / MS_PER_DAY);
  return { ...entry, ageDays, stale: ageDays > MAX_VERIFICATION_AGE_DAYS };
});

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(entries, null, 2));
} else {
  const stale = entries.filter((e) => e.stale);
  if (stale.length > 0) {
    console.log(
      [
        `These /compare pages were last verified more than ${MAX_VERIFICATION_AGE_DAYS} days ago (as of ${today}).`,
        'For the DorkOS marketing agent: re-check each page against its sources, fix what changed, then set its',
        '`lastVerified` in `apps/site/src/layers/features/marketing/lib/comparisons.ts` to the day you checked.',
        'Do not change the date without re-checking: the page tells readers when we last checked.',
        '',
        ...stale.map(
          (e) =>
            `- \`${e.slug}\`: last verified ${e.lastVerified} (${e.ageDays} days) — https://dorkos.ai/compare/${e.slug}`
        ),
      ].join('\n')
    );
  }
}
