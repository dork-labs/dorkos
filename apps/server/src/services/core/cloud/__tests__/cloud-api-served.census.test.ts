/**
 * Census: the `served` flag on each `/v1` route family in `@dork-labs/cloud-api`
 * says what the app really does.
 *
 * An `app` family must have at least one non-test caller in the app; a
 * `planned` or `legacy-client` family must have none, or its flag is stale and
 * should say `app`. A caller is a non-test source file that imports
 * `V1_ROUTES` or `v1Path` from `@dork-labs/cloud-api` and names one of the
 * family's keys on it. Comments are not read, so a mention cannot count.
 * Only a direct named import counts: a call through a wrapper, a namespace
 * import or a double-quoted specifier is not seen, so keep callers importing
 * the tables by name.
 *
 * The test-mode fake cloud (`services/runtimes/test-mode/`) is left out: it
 * answers these routes for tests, it does not call them.
 */
import fs from 'node:fs';
import path from 'node:path';

import { V1_ROUTE_FAMILIES } from '@dork-labs/cloud-api';
import { describe, expect, it } from 'vitest';

import { lexWithoutComments } from '../../../../../../../scripts/lib/code-only.mjs';

const REPO = path.resolve(__dirname, '../../../../../../..');

/** Every directory app code that may call the cloud lives in. */
const ROOTS = [
  'apps/server/src',
  'apps/client/src',
  ...fs
    .readdirSync(path.join(REPO, 'packages'))
    .filter((name) => name !== 'cloud-api')
    .map((name) => `packages/${name}/src`)
    .filter((dir) => fs.existsSync(path.join(REPO, dir))),
];

/** Directories that hold no caller: tests, build output, the fake cloud and dev showcases. */
const SKIPPED_DIRS = new Set(['__tests__', 'node_modules', 'dist', 'test-mode', 'dev']);

/** Every non-test source file under a directory, relative to the repo. */
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : sourceFiles(rel);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name) ? [rel] : [];
  });
}

/** A source with its comments blanked and its strings kept, by the shared stripper. */
function withoutComments(source: string, file: string): string {
  return lexWithoutComments(source, file).code;
}

/** The route-table names a file imports from the package root, as they are used. */
function importedTables(source: string): string[] {
  const tables: string[] = [];
  for (const match of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'@dork-labs\/cloud-api'/g)) {
    for (const name of ['V1_ROUTES', 'v1Path']) {
      if (new RegExp(`\\b${name}\\b`).test(match[1]!)) tables.push(name);
    }
  }
  return tables;
}

const callers = ROOTS.flatMap(sourceFiles)
  .map((file) => ({
    file,
    source: withoutComments(fs.readFileSync(path.join(REPO, file), 'utf8'), file),
  }))
  .map(({ file, source }) => ({ file, source, tables: importedTables(source) }))
  .filter(({ tables }) => tables.length > 0);

/** The non-test files that call at least one of a family's routes. */
function familyCallers(family: { routes: readonly string[]; paths: readonly string[] }): string[] {
  const names = [
    ...family.routes.map((key) => ['V1_ROUTES', key] as const),
    ...family.paths.map((key) => ['v1Path', key] as const),
  ];
  return callers
    .filter(({ source, tables }) =>
      names.some(
        ([table, key]) =>
          tables.includes(table) && new RegExp(`\\b${table}\\.${key}\\b`).test(source)
      )
    )
    .map(({ file }) => file);
}

const entries = Object.entries(V1_ROUTE_FAMILIES);

describe('cloud-api route families: served', () => {
  it('finds the app calling the cloud at all', () => {
    expect(callers.length).toBeGreaterThan(0);
  });

  it.each(entries.filter(([, family]) => family.served === 'app'))(
    '%s (app) has a non-test caller in the app',
    (_name, family) => {
      expect(familyCallers(family)).not.toEqual([]);
    }
  );

  it.each(entries.filter(([, family]) => family.served !== 'app'))(
    '%s (planned or legacy-client) has no caller in the app yet',
    (_name, family) => {
      expect(familyCallers(family)).toEqual([]);
    }
  );
});
