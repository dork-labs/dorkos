#!/usr/bin/env node
/**
 * Find the release the `timing-backup` row compares with (DOR-5740): the newest published version
 * before the last published one whose migration journal is shorter. That release's own upgrade to
 * the last published version is the last time a pre-migration backup ran, and the PM's bar
 * (Dec 15) is the candidate's backup at most 1.10x that one, on the same data.
 *
 * Packs candidates from the public registry one at a time, newest first, reading only each
 * tarball's `dist/drizzle/meta/_journal.json`. Prints the chosen tarball's path, or nothing when
 * none of the last 40 releases qualifies.
 *
 * Usage: node pick-older.mjs <last published tgz> <dir to pack into>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const [oldTgz, dir] = process.argv.slice(2);
if (!oldTgz || !dir) {
  console.error('usage: pick-older.mjs <last published tgz> <dir>');
  process.exit(2);
}
mkdirSync(dir, { recursive: true });
const journal = (tgz) =>
  JSON.parse(
    execFileSync('tar', ['-xzOf', tgz, 'package/dist/drizzle/meta/_journal.json'], {
      encoding: 'utf8',
    })
  ).entries.length;
const version = (tgz) =>
  JSON.parse(execFileSync('tar', ['-xzOf', tgz, 'package/package.json'], { encoding: 'utf8' }))
    .version;
const cmp = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

const oldVersion = version(oldTgz);
const oldJournal = journal(oldTgz);
const all = JSON.parse(
  execFileSync('npm', ['view', 'dorkos', 'versions', '--json'], { encoding: 'utf8' })
)
  .filter((v) => /^\d+\.\d+\.\d+$/.test(v) && cmp(v, oldVersion) < 0)
  .sort(cmp)
  .reverse()
  .slice(0, 40);
for (const v of all) {
  execFileSync('npm', ['pack', `dorkos@${v}`, '--pack-destination', dir, '--loglevel=error'], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const tgz = path.join(dir, `dorkos-${v}.tgz`);
  const n = journal(tgz);
  console.error(`pick-older: ${v} has ${n} migrations (${oldVersion} has ${oldJournal})`);
  if (n < oldJournal) {
    for (const f of readdirSync(dir)) if (f !== path.basename(tgz)) rmSync(path.join(dir, f));
    console.log(tgz);
    process.exit(0);
  }
}
console.error(
  `pick-older: none of the ${all.length} releases before ${oldVersion} has fewer migrations`
);
