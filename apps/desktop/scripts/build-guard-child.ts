import { execFileSync } from 'child_process';
import { rmSync } from 'fs';
import path from 'path';
import { build, type Message, type Plugin } from 'esbuild';
import { copyGuestPluginArchive } from '../../server/src/services/computers/backend/guest-plugin-archive.js';

/** What fails a build on a warning it doesn't expect. */
type AssertNoWarnings = (warnings: Message[]) => Promise<void>;

/**
 * Check a forked child's bundle: no warnings, and it parses. A bad one takes the whole server
 * output with it, so a half-built folder can't be packaged.
 *
 * @param out - The desktop build's output folder.
 * @param outfile - The bundle.
 * @param warnings - What esbuild warned about.
 * @param assertNoWarnings - Fails the build on a warning it doesn't expect.
 */
export async function checkChildBundle(
  out: string,
  outfile: string,
  warnings: Message[],
  assertNoWarnings: AssertNoWarnings
): Promise<void> {
  try {
    await assertNoWarnings(warnings);
    execFileSync(process.execPath, ['--check', outfile], { stdio: 'inherit' });
  } catch (err) {
    rmSync(path.join(out, 'server'), { recursive: true, force: true });
    throw err;
  }
}

/**
 * Bundle OpenCode's sidecar owner, the shell guard's reader and the doc renderer's worker thread
 * as separate CommonJS children.
 * Each ships beside the server and is unpacked from app.asar, matching the CLI filenames.
 *
 * @param root - The repo's root.
 * @param out - The desktop build's output folder.
 * @param plugin - The plugin that resolves DorkOS's own packages to source.
 * @param assertNoWarnings - Fails the build on a warning it doesn't expect.
 */
export async function buildRuntimeChildren(
  root: string,
  out: string,
  plugin: Plugin,
  assertNoWarnings: AssertNoWarnings
): Promise<void> {
  const outfile = path.join(out, 'server/shell-guard-child.cjs');
  const result = await build({
    entryPoints: [
      path.join(root, 'apps/server/src/services/runtimes/claude-code/shell-guard/guard-child.ts'),
    ],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'cjs',
    outfile,
    plugins: [plugin],
  });
  await checkChildBundle(out, outfile, result.warnings, assertNoWarnings);

  // A published doc is parsed on this thread, never the server's (DOR-5686).
  const docOutfile = path.join(out, 'server/doc-render-worker.cjs');
  const docResult = await build({
    entryPoints: [path.join(root, 'apps/server/src/services/publishing/doc-render-worker.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'cjs',
    outfile: docOutfile,
    plugins: [plugin],
  });
  await checkChildBundle(out, docOutfile, docResult.warnings, assertNoWarnings);

  const ownerOutfile = path.join(out, 'server/opencode-sidecar-owner.cjs');
  const ownerResult = await build({
    entryPoints: [
      path.join(root, 'apps/server/src/services/runtimes/opencode/sidecar-owner/anchor-entry.ts'),
    ],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'cjs',
    outfile: ownerOutfile,
  });
  await checkChildBundle(out, ownerOutfile, ownerResult.warnings, assertNoWarnings);
  if (process.platform === 'darwin') await copyGuestPluginArchive(root, path.join(out, 'server'));
}

/**
 * Bundle the Terminal command (DOR-3105): the `dorkos` that `~/.local/bin/dorkos` runs with the
 * app's own Node (`ELECTRON_RUN_AS_NODE`). One ES module at `dist/cli/dorkos.mjs` (ESM because the
 * browser code reads `import.meta.url`, with the server bundle's `require` shim), unpacked from
 * app.asar (`electron-builder.yml`) so it is a real file a shell can name. Only the browser commands
 * and the version; `packages/cli/src/desktop/terminal-command.ts` says why.
 *
 * @param root - The repo's root.
 * @param out - The desktop build's output folder.
 * @param plugin - The plugin that resolves DorkOS's own packages to source.
 * @param assertNoWarnings - Fails the build on a warning it doesn't expect.
 * @param version - The app's version, printed by `dorkos --version`.
 */
export async function buildTerminalCommand(
  root: string,
  out: string,
  plugin: Plugin,
  assertNoWarnings: AssertNoWarnings,
  version: string
): Promise<void> {
  rmSync(path.join(out, 'cli'), { recursive: true, force: true });
  const outfile = path.join(out, 'cli/dorkos.mjs');
  const result = await build({
    entryPoints: [path.join(root, 'packages/cli/src/desktop/terminal-command-main.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'esm',
    outfile,
    banner: {
      js: "import { createRequire as __cjsRequire } from 'module'; const require = __cjsRequire(import.meta.url);",
    },
    // Unpacked beside it in the app (asarUnpack), like the server bundle's own copy.
    external: ['playwright-core'],
    define: { __CLI_VERSION__: JSON.stringify(version) },
    plugins: [plugin],
  });
  try {
    await assertNoWarnings(result.warnings);
    execFileSync(process.execPath, ['--check', outfile], { stdio: 'inherit' });
  } catch (err) {
    rmSync(path.join(out, 'cli'), { recursive: true, force: true });
    throw err;
  }
}
