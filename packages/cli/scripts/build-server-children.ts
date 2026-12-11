import path from 'node:path';
import { build, type Message, type Plugin } from 'esbuild';
import { copyGuestPluginArchive } from '../../../apps/server/src/services/computers/backend/guest-plugin-archive.js';
import { DATA_UPDATE_WORKER_FILE } from '../../db/src/data-update/worker-file.js';

/**
 * Bundle the small forked children alongside the CLI server.
 *
 * @param root - The repo's root.
 * @param out - The CLI build's output folder.
 * @param plugin - Resolves DorkOS packages to source.
 * @param assertNoWarnings - Fails the build on a warning it doesn't expect.
 */
export async function buildServerChildren(
  root: string,
  out: string,
  plugin: Plugin,
  assertNoWarnings: (label: string, warnings: Message[]) => Promise<void>
): Promise<void> {
  const guardChildBundle = await build({
    entryPoints: [
      path.join(root, 'apps/server/src/services/runtimes/claude-code/shell-guard/guard-child.ts'),
    ],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'cjs',
    outfile: path.join(out, 'server/shell-guard-child.cjs'),
    plugins: [plugin],
  });
  await assertNoWarnings('shell guard child', guardChildBundle.warnings);

  // A published doc is parsed on this thread, never the server's (DOR-5686).
  const docRenderWorker = await build({
    entryPoints: [path.join(root, 'apps/server/src/services/publishing/doc-render-worker.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'cjs',
    outfile: path.join(out, 'server/doc-render-worker.cjs'),
    plugins: [plugin],
  });
  await assertNoWarnings('doc render worker', docRenderWorker.warnings);

  const owner = await build({
    entryPoints: [
      path.join(root, 'apps/server/src/services/runtimes/opencode/sidecar-owner/anchor-entry.ts'),
    ],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'cjs',
    outfile: path.join(out, 'server/opencode-sidecar-owner.cjs'),
  });
  await assertNoWarnings('OpenCode sidecar owner', owner.warnings);

  // The data update's worker thread (packages/db/src/data-update/run.ts). The
  // server starts it from beside its own bundle by this exact name, so the first
  // start after an upgrade backs up and migrates off the main thread and can
  // report progress. ESM like the server, with the same `require` shim, and
  // better-sqlite3 external, resolved from the CLI's node_modules.
  const dataUpdateWorker = await build({
    entryPoints: [path.join(root, 'packages/db/src/data-update/worker.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'esm',
    outfile: path.join(out, 'server', DATA_UPDATE_WORKER_FILE),
    external: ['better-sqlite3'],
    plugins: [plugin],
    banner: {
      js: "import { createRequire as __cjsRequire } from 'module'; import { fileURLToPath as __fup } from 'url'; const require = __cjsRequire(import.meta.url); const __filename = __fup(import.meta.url);",
    },
  });
  await assertNoWarnings('data update worker', dataUpdateWorker.warnings);

  // The npm package built on Linux must also work on an Apple Silicon Mac.
  await copyGuestPluginArchive(root, path.join(out, 'server'));
}
