/**
 * Vitest config for the spike's behaviour tests. `PGLITE_MEASURE_BACKEND` picks the store:
 * `pglite` resolves `pg` to the stand-in for every module, the space code included; `postgres`
 * resolves it to the real driver the space app ships with.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const here = fileURLToPath(new URL('.', import.meta.url));
const packages = fileURLToPath(new URL('../../packages/', import.meta.url));
const backend = process.env.PGLITE_MEASURE_BACKEND ?? 'pglite';
const pgTarget =
  backend === 'pglite'
    ? `${here}pg-on-pglite.ts`
    : fileURLToPath(new URL('../../apps/server/node_modules/pg/esm/index.mjs', import.meta.url));

/** Exact `pg` only: `pg/lib/...` and `pg-types` still resolve to the real package. */
function pgAlias(): Plugin {
  return {
    name: 'pg-alias',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source !== 'pg') return null;
      // The stand-in loads the real driver's pieces by path, never through `pg`.
      if (importer?.endsWith('pg-on-pglite.ts')) return null;
      return pgTarget;
    },
  };
}

/** As apps/space/vitest.pg.config.ts: some workspace packages ship only a built entry. */
const SOURCE_PACKAGES = new Set([
  'a2a-gateway',
  'decisions',
  'extension-api',
  'harness',
  'keep-awake',
  'marketplace',
  'memory',
  'mesh',
  'operating-skills',
  'relay',
  'skills',
]);
function packagesFromSource(): Plugin {
  return {
    name: 'packages-from-source',
    enforce: 'pre',
    resolveId(source) {
      const match = /^@dorkos\/([^/]+)(\/.+)?$/.exec(source);
      if (!match || !SOURCE_PACKAGES.has(match[1])) return null;
      const manifest = JSON.parse(readFileSync(`${packages}${match[1]}/package.json`, 'utf8'));
      const entry = manifest.exports[match[2] ? `.${match[2]}` : '.'];
      const types = typeof entry === 'object' ? entry.types : undefined;
      return types?.endsWith('.ts') && !types.endsWith('.d.ts')
        ? `${packages}${match[1]}/${types.slice(2)}`
        : null;
    },
  };
}

export default defineConfig({
  plugins: [pgAlias(), packagesFromSource()],
  test: {
    name: `pglite-measure-${backend}`,
    environment: 'node',
    dir: here,
    include: [process.env.PGLITE_MEASURE_INCLUDE ?? 'behaviours/**/*.test.ts'],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    fileParallelism: false,
    server: { deps: { inline: [/apps\/server\/src/] } },
  },
});
