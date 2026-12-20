/**
 * Create an empty database holding a build's schema by applying that build's own migrations
 * folder (`<package>/dist/drizzle` in a packed tarball). For working on the seed without booting
 * a server; the release-qa rows themselves get the old schema by booting the old build.
 *
 * Usage: pnpm exec tsx scripts/release-qa/seed/apply-migrations.ts <migrations folder> <new dork.db>
 *
 * @module scripts/release-qa/seed/apply-migrations
 */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dbRequire = createRequire(path.resolve(here, '../../../packages/db/package.json'));
const Database = dbRequire('better-sqlite3') as typeof import('better-sqlite3');
const { drizzle } = dbRequire(
  'drizzle-orm/better-sqlite3'
) as typeof import('drizzle-orm/better-sqlite3');
const { migrate } = dbRequire(
  'drizzle-orm/better-sqlite3/migrator'
) as typeof import('drizzle-orm/better-sqlite3/migrator');

const [folder, file] = process.argv.slice(2);
if (!folder || !file) {
  console.error('usage: apply-migrations.ts <migrations folder> <new dork.db>');
  process.exit(2);
}
if (existsSync(file)) {
  console.error(`refusing: ${file} already exists`);
  process.exit(2);
}
const sqlite = new Database(file);
sqlite.pragma('journal_mode = WAL');
migrate(drizzle(sqlite), { migrationsFolder: folder });
const n = (sqlite.prepare('select count(*) as n from __drizzle_migrations').get() as { n: number })
  .n;
sqlite.close();
console.log(`${n} migrations applied -> ${file}`);
