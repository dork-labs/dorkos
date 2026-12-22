#!/usr/bin/env node
/**
 * Build `seed-home.ts` into one self-contained script (DOR-5740). The schema and the audit hash
 * come from this checkout and are bundled in; better-sqlite3 stays outside, loaded from the old
 * build's install at run time, so the seed runs on whatever machine runs the rows.
 *
 * Usage (from anywhere in the repo, after `pnpm install` and a build of @dorkos/shared):
 *   node scripts/release-qa/seed/bundle.mjs <out.mjs>
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const out = process.argv[2];
if (!out) {
  console.error('usage: bundle.mjs <out.mjs>');
  process.exit(2);
}
/**
 * Columns the server reads with SQLite's JSON functions. Not every one is typed as JSON in the
 * schema (`turn_runs.ending_detail` is plain text), and the server's SQL throws "malformed JSON"
 * on a value that isn't, so the seed must write JSON there. Found by reading the source:
 * `json_extract(${table.column}, ...)` in Drizzle templates, and `json_extract(column, ...)` in raw SQL.
 */
function jsonColumns() {
  const templ = new Set();
  const raw = new Set();
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '__tests__' || e.name === 'dist') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.ts$/.test(e.name)) {
        const src = readFileSync(p, 'utf8');
        for (const m of src.matchAll(
          /json_(?:extract|each|type|valid|array_length|tree)\(\s*\$\{\s*(\w+)\.(\w+)\s*\}/g
        ))
          templ.add(`${m[1]}.${m[2]}`);
        for (const m of src.matchAll(
          /json_(?:extract|each|type|valid|array_length|tree)\(\s*[`"]?(?:\w+[`"]?\.[`"]?)?([a-z][a-z0-9_]*)[`"]?\s*[,)]/g
        ))
          raw.add(m[1]);
      }
    }
  };
  for (const d of ['apps/server/src', 'packages/db/src', 'packages/shared/src'])
    walk(path.join(root, d));
  return { templ: [...templ].sort(), raw: [...raw].sort() };
}

// esbuild is a dependency of the CLI package, which builds the tarball the rows test.
const { build } = createRequire(path.join(root, 'packages/cli/package.json'))('esbuild');
const json = jsonColumns();
await build({
  entryPoints: [path.join(here, 'seed-home.ts')],
  outfile: out,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // drizzle-orm resolves from the db package, so the schema and the seed share one copy of it.
  nodePaths: [
    path.join(root, 'packages/db/node_modules'),
    path.join(root, 'apps/server/node_modules'),
  ],
  // Every import of better-sqlite3 (the seed's and @dorkos/db's own) becomes the old build's copy,
  // named by RELEASE_QA_SQLITE_FROM (its package.json), so the native module matches this machine.
  plugins: [
    {
      name: 'old-build-sqlite',
      setup(b) {
        b.onResolve({ filter: /^better-sqlite3$/ }, () => ({
          path: 'better-sqlite3',
          namespace: 'old-build-sqlite',
        }));
        b.onLoad({ filter: /.*/, namespace: 'old-build-sqlite' }, () => ({
          contents:
            "import { createRequire } from 'node:module';\n" +
            'const from = process.env.RELEASE_QA_SQLITE_FROM;\n' +
            "if (!from) throw new Error('RELEASE_QA_SQLITE_FROM must name the old build\\'s package.json');\n" +
            "export default createRequire(from)('better-sqlite3');\n",
          loader: 'js',
        }));
      },
    },
  ],
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  define: { __RELEASE_QA_JSON_COLUMNS__: JSON.stringify(json) },
  logLevel: 'warning',
});
console.log(
  `seed bundled -> ${out} (${json.templ.length} schema JSON reads, ${json.raw.length} raw-SQL JSON columns)`
);
