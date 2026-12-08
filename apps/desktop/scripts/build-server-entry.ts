import path from 'node:path';
import { build, type Plugin } from 'esbuild';

/**
 * Shims `require` and `__filename`, the two CJS globals real ESM lacks that a
 * handful of bundled dependencies still reach for. Shared by every ESM bundle
 * here, the same as packages/cli/scripts/build.ts's server bundle.
 */
const ESM_CJS_BANNER =
  "import { createRequire as __cjsRequire } from 'module'; import { fileURLToPath as __fup } from 'url'; const require = __cjsRequire(import.meta.url); const __filename = __fup(import.meta.url);";

/**
 * The data update's worker file. Must equal `DATA_UPDATE_WORKER_FILE` in
 * `packages/db`: the server resolves it beside its own bundle, preferring an
 * `app.asar.unpacked` twin (electron-builder.yml unpacks it).
 */
export const DATA_UPDATE_WORKER_FILE = 'data-update-worker.mjs';

/** Emit just the server entry and its map, leaving other packaged assets in place. */
export async function emitDesktopServerEntry({
  desktop,
  version,
  plugins,
  ownerReceipt,
}: {
  desktop: string;
  version: string;
  plugins: Plugin[];
  ownerReceipt?: string;
}) {
  if (ownerReceipt !== undefined && !/^[0-9a-f]{64}$/.test(ownerReceipt))
    throw new Error('Expected a Windows OpenCode owner receipt digest');
  // ESM, not CJS, and `.mjs` (not `.js`): apps/server's source is ESM
  // throughout and much of it computes its own `__dirname` via
  // `path.dirname(fileURLToPath(import.meta.url))` — esbuild leaves
  // `import.meta` empty when targeting the "cjs" output format (it warns
  // "import.meta is not available with the cjs output format"), which would
  // make every one of those computed paths throw at runtime. `.mjs` makes
  // Node treat the file as ESM unambiguously, independent of
  // apps/desktop/package.json's (CommonJS-default, unset) "type" field —
  // which stays untouched so electron-vite's CJS main-process output is
  // unaffected. The `banner` below shims `require`/`__filename`, the two
  // CJS globals real ESM lacks that a handful of bundled dependencies still
  // reach for — same as packages/cli/scripts/build.ts's server bundle.
  //
  // Output lands at dist/server/server-entry.mjs — nested one level under
  // dist/, not flat — because two runtime consumers resolve sibling
  // directories relative to this bundle's own `__dirname` (which, for a
  // single-file esbuild bundle, is wherever the OUTPUT file lives, not
  // wherever the source lived):
  //   - @dorkos/db's runMigrations: path.join(__dirname, '../drizzle')
  //   - ensureCoreExtensions's CORE_SOURCE_DIR: path.resolve(__dirname, '../../core-extensions')
  // Nesting under dist/server/ makes those land at dist/drizzle/ and
  // <desktop pkg root>/core-extensions/ respectively — both copied by buildServer —
  // exactly mirroring packages/cli/scripts/build.ts's dist/server/index.js
  // layout (DOR-245) instead of leaking build output outside the package.
  const outfile = path.join(desktop, 'dist/server/server-entry.mjs');
  const result = await build({
    entryPoints: [path.join(desktop, 'src/server-entry.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'esm',
    outfile,
    banner: { js: ESM_CJS_BANNER },
    external: [
      // Runtime SDKs — each ships a native/vendored binary that can't be
      // inlined, so keep them external (resolved at runtime from this
      // package's node_modules, unpacked from app.asar where needed). Kept
      // in sync with packages/cli/scripts/build.ts's identical server-bundle
      // external list; both bundle the exact same apps/server/src/index.ts
      // module graph.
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
      'cors',
      'dotenv',
      'uuid',
      'zod',
      'conf',
    ],
    plugins,
    define: {
      __CLI_VERSION__: JSON.stringify(version),
      ...(ownerReceipt
        ? { __OPENCODE_OWNER_RECEIPTS__: JSON.stringify({ x64: ownerReceipt }) }
        : {}),
    },
    sourcemap: true,
    // Consumed by verifyBundleLoadable — the authoritative list of what
    // the emitted bundle still resolves at runtime.
    metafile: true,
  });

  return { outfile, result };
}

/**
 * Emit the data update's worker thread beside the server entry: the backup and
 * the migrations run there on their own SQLite connection, so the server's
 * main thread stays free to send heartbeats. ESM with the server entry's
 * banner; `better-sqlite3` stays external through the caller's plugins, as in
 * the server entry.
 *
 * @param root - The repo's root.
 * @param desktop - The desktop package's folder.
 * @param plugins - The server entry's plugins (DorkOS source, native externals).
 */
export async function emitDataUpdateWorker({
  root,
  desktop,
  plugins,
}: {
  root: string;
  desktop: string;
  plugins: Plugin[];
}) {
  const outfile = path.join(desktop, 'dist/server', DATA_UPDATE_WORKER_FILE);
  const result = await build({
    entryPoints: [path.join(root, 'packages/db/src/data-update/worker.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'esm',
    outfile,
    banner: { js: ESM_CJS_BANNER },
    plugins,
    // Read by verifyBundleLoadable, as for the server entry.
    metafile: true,
  });
  return { outfile, result };
}
