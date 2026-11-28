/**
 * Build the spike's one bundle, `out/x/entry.mjs`, from `entry.ts`, the way the CLI bundles the
 * server (`packages/cli/scripts/build.ts`): the same source plugin, the same externals, the same
 * defines and banner, with `pg` pointed at the stand-in. Run through `pnpm heavy`:
 *
 *   pnpm heavy node_modules/.bin/tsx scripts/pglite-measure/build.ts
 *
 * Externals resolve at run time from `node_modules` above the bundle. The root has most of them;
 * the rest are linked into `scripts/pglite-measure/node_modules` from the server's own folder.
 * `takedown/evidence/record.ts` reads a package.json two folders above itself, which is why the
 * bundle sits two folders under this one, beside `package.json`.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'esbuild';
import { communityMigrationCompatibilityId } from '../lib/community-migration-id.mjs';
import { dorkosSourcePlugin } from '../../packages/cli/scripts/build.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const OUT = join(HERE, 'out/x/entry.mjs');
const requireFromCli = createRequire(join(ROOT, 'packages/cli/package.json'));
const { build } = requireFromCli('esbuild') as typeof import('esbuild');

/** The CLI's server externals (packages/cli/scripts/build.ts), plus PGlite and its files. */
const EXTERNAL = [
  '@anthropic-ai/claude-agent-sdk',
  '@composio/core',
  '@openai/codex-sdk',
  '@opencode-ai/sdk',
  '@ngrok/ngrok',
  'playwright-core',
  '@asteasolutions/zod-to-openapi',
  'better-sqlite3',
  'node-pty',
  'esbuild',
  'express',
  'dotenv',
  'uuid',
  'zod',
  '@inquirer/prompts',
  // PGlite finds its .wasm and .data beside its own files; inlined, it would look beside ours.
  '@electric-sql/pglite',
];

/** Exact `pg` goes to the stand-in; `pg/...` subpaths and `pg-types` stay the real ones. */
function pgStandIn(): Plugin {
  return {
    name: 'pg-stand-in',
    setup(b) {
      b.onResolve({ filter: /^pg$/ }, () => ({ path: join(HERE, 'pg-on-pglite.ts') }));
    },
  };
}

/** Link each external the root cannot resolve from the server's own node_modules. */
function linkExternals(): void {
  const local = join(HERE, 'node_modules');
  for (const name of EXTERNAL) {
    if (existsSync(join(ROOT, 'node_modules', name))) continue;
    const from = join(ROOT, 'apps/server/node_modules', name);
    if (!existsSync(from)) {
      console.warn(`[pglite-measure] external ${name} not found in the root or the server`);
      continue;
    }
    const to = join(local, name);
    if (existsSync(to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    symlinkSync(from, to);
  }
}

const { version } = JSON.parse(readFileSync(join(ROOT, 'packages/cli/package.json'), 'utf8')) as {
  version: string;
};
rmSync(join(HERE, 'out'), { recursive: true, force: true });
linkExternals();
const started = Date.now();
let warnings = 0;
for (const [source, output] of [
  ['entry.ts', OUT],
  ['gate2.ts', join(HERE, 'out/x/gate2.mjs')],
]) {
  const result = await build({
    entryPoints: [join(HERE, source)],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'esm',
    outfile: output,
    external: EXTERNAL,
    plugins: [pgStandIn(), dorkosSourcePlugin(ROOT)],
    define: {
      __CLI_VERSION__: JSON.stringify(version),
      __COMMUNITY_MIGRATION_COMPATIBILITY_ID__: JSON.stringify(
        communityMigrationCompatibilityId(join(ROOT, 'apps/space/migrations'))
      ),
    },
    sourcemap: true,
    logLevel: 'warning',
    banner: {
      js: "import { createRequire as __cjsRequire } from 'module'; import { fileURLToPath as __fup } from 'url'; const require = __cjsRequire(import.meta.url); const __filename = __fup(import.meta.url);",
    },
  });
  warnings += result.warnings.length;
}
// Eight space files run as a command when `process.argv[1]` is their own file (migrate.ts:150 and
// seven more). Bundled, every module's file is the bundle, so started directly they would all
// run. A one-line launcher keeps argv[1] apart from the bundle; no space file is edited.
writeFileSync(join(HERE, 'out/x/start.mjs'), "await import('./entry.mjs');\n");
// The Node this bundle and its native modules (better-sqlite3) were built for, by absolute path:
// line 1 the binary, line 2 its version. cold-run.py and warm-run.sh run only this binary, so a
// Terminal whose default Node differs cannot start the wrong one (ops, 2026-11-28).
writeFileSync(join(HERE, 'out/x/node-path.txt'), `${process.execPath}\n${process.version}\n`);
// As the CLI build (its steps 2.5 and 2.6): migrations at ../drizzle from the bundle, and the core
// extensions' source two folders above it.
cpSync(join(ROOT, 'packages/db/drizzle'), join(HERE, 'out/drizzle'), { recursive: true });
rmSync(join(HERE, 'core-extensions'), { recursive: true, force: true });
cpSync(join(ROOT, 'apps/server/src/core-extensions'), join(HERE, 'core-extensions'), {
  recursive: true,
});
console.log(`[pglite-measure] built ${OUT} in ${Date.now() - started} ms, ${warnings} warnings`);
