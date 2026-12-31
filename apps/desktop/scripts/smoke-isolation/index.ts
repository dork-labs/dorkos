import { execFile } from 'child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import { build } from 'esbuild';
import { helperBinary } from '../helper-binary';
import { assertOpenCodeSidecarOwner } from '../smoke-opencode-owner';
import { assertShellGuard } from '../smoke-shell-guard';

/**
 * The packaged-desktop proof for isolated extensions (DOR-2686 task 3.6).
 *
 * In the packaged app the server runs in an Electron `utilityProcess`, whose
 * `process.execPath` is the app's own helper binary, so every isolated
 * extension is forked on THAT binary with `ELECTRON_RUN_AS_NODE=1`, from the
 * `extension-child.cjs` the build unpacked beside `app.asar`. Whether that
 * Node honours `--permission` is the open question this step answers for the
 * build that was just packaged: it forks the packaged child on the packaged
 * helper, through the real `IsolatedExtensionHost`, and requires
 *
 * - the self-check to pass (the permission model on, the positive control
 *   true, and child processes, workers, addons, WASI and writing `/` off);
 * - a read of DorkOS's data directory, and a listing of `/`, to be denied;
 * - a connection to a listening but undeclared port to be refused by the
 *   network guard, with the server seeing no connection.
 *
 * If Electron ignored the flags, the self-check fails and so does this step;
 * the runtime refuses to run isolated extensions in that case anyway (fail
 * closed), and that is a finding to report, never a check to weaken.
 *
 * The host runs on the packaged helper too, as it does in the app, not on this
 * script's Node: the two ends talk in V8's own message format, which changes
 * between V8 versions, so plain Node may be unable to read Electron's messages.
 *
 * What it does not reproduce: the `utilityProcess` parent itself. The host here
 * is the helper run as plain Node; the child's binary, flags, environment and
 * bootstrap are the ones the packaged server uses.
 */

const HOST_SOURCE = fileURLToPath(new URL('host.ts', import.meta.url));
/** Far above a healthy run (seconds), so only a hang reaches it. */
const HOST_TIMEOUT_MS = 60_000;

/**
 * Prove the packaged app runs isolated extensions with their limits on.
 *
 * @param appPath - The packaged `.app` bundle.
 * @returns A one-line summary for the smoke log.
 */
async function assertExtensionIsolation(appPath: string): Promise<string> {
  const child = path.join(
    appPath,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'dist',
    'server',
    'extension-child.cjs'
  );
  if (!existsSync(child)) {
    throw new Error(
      `The packaged app has no unpacked extension child at ${child}. electron-builder.yml must ` +
        `asarUnpack dist/server/extension-child.cjs, and build-server.ts must emit it.`
    );
  }
  const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dorkos-smoke-isolation-host-')));
  try {
    const host = path.join(tmp, 'host.mjs');
    await build({
      entryPoints: [HOST_SOURCE],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node22.22',
      outfile: host,
      // The host's imports reach native addons this check never calls.
      loader: { '.node': 'empty' },
      // As every shipped bundle does; without it the server looks for the repo's package.json.
      define: { __CLI_VERSION__: JSON.stringify('0.0.0-smoke') },
      banner: {
        js: "import { createRequire as __cjsRequire } from 'module'; const require = __cjsRequire(import.meta.url);",
      },
    });
    const { stdout } = await promisify(execFile)(helperBinary(appPath), [host, child], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      timeout: HOST_TIMEOUT_MS,
    });
    const summary = stdout.trim();
    // An exit of 0 with nothing said proves nothing.
    if (!summary.includes('self-check passed')) {
      throw new Error(`The isolation witness ended without a result: ${JSON.stringify(stdout)}`);
    }
    return summary;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Prove every child the packaged server forks on its helper binary.
 *
 * @param appPath - The packaged `.app` bundle.
 * @returns Lines for the smoke log.
 */
export async function assertForkedChildren(appPath: string): Promise<string> {
  return [
    `      Isolated extensions: ${await assertExtensionIsolation(appPath)}`,
    `      Shell guard: ${await assertShellGuard(appPath)}`,
    `      OpenCode sidecar owner: ${await assertOpenCodeSidecarOwner(appPath)}`,
  ].join('\n');
}
