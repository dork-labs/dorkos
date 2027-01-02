/**
 * Isolation on Electron's own Node (DOR-2686 task 3.6).
 *
 * The packaged desktop app's server runs in an Electron `utilityProcess`, so
 * the child it forks runs on an Electron binary with `ELECTRON_RUN_AS_NODE=1`,
 * not on a stock Node. Whether that Node honours `--permission` is exactly
 * what the self-check exists to find out, and this suite asks it directly:
 * the REAL child bootstrap, forked on the Electron binary the desktop app
 * depends on, must pass the self-check and then show the same refusals the
 * stock-Node suites assert.
 *
 * The host runs on Electron too (`fixtures/electron-host.ts`), as it does in
 * the app. The two ends talk in V8's own message format, which changes between
 * V8 versions, so a host on this suite's Node cannot read Electron 45's child.
 *
 * What this does NOT prove: the signed, packaged app. That binary is the
 * same Electron build with a different name, an ASAR archive and code
 * signing; `apps/desktop/scripts/smoke-packaged.ts` runs the same check
 * against the packaged app's own helper binary in the desktop-smoke job.
 *
 * Skips, saying why, when the Electron binary is not installed or cannot run
 * as plain Node on this machine (a headless Linux runner without its
 * libraries). When it runs, every assertion can fail.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { cleanup, countingServer, createHarness, type Harness } from './isolation-harness.js';
import type { ElectronHostJob, ElectronHostReport } from './fixtures/electron-host.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../..');

/** The Electron binary the desktop app depends on, if it runs as Node here. */
function electronBinary(): { path: string | null; why: string } {
  let binary: string;
  try {
    const requireFromDesktop = createRequire(path.join(ROOT, 'apps/desktop/package.json'));
    binary = requireFromDesktop('electron') as unknown as string;
  } catch {
    return { path: null, why: 'electron is not installed' };
  }
  const probeRun = spawnSync(binary, ['-e', 'process.stdout.write(process.versions.electron)'], {
    env: { ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 20_000,
  });
  if (probeRun.status !== 0 || !probeRun.stdout) {
    return {
      path: null,
      why: `electron cannot run as Node here (${probeRun.stderr || probeRun.error})`,
    };
  }
  return { path: binary, why: `Electron ${probeRun.stdout}` };
}

const electron = electronBinary();
console.info(`[electron-run-as-node] ${electron.path ? 'running on' : 'skipped:'} ${electron.why}`);

/**
 * Run a host on the Electron binary, and have it start a child and probe it.
 *
 * @param h - The harness.
 * @param probes - The probes to call, each a name and its arguments.
 * @param testSeams - The host's test seams.
 */
async function onElectron(
  h: Harness,
  probes: ElectronHostJob['probes'],
  testSeams: ElectronHostJob['options']['testSeams'] = { probes: true }
): Promise<ElectronHostReport> {
  const host = path.join(h.tmp, 'electron-host.mjs');
  await build({
    entryPoints: [fileURLToPath(new URL('fixtures/electron-host.ts', import.meta.url))],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22.22',
    outfile: host,
    // The host's imports reach native addons this suite never calls.
    loader: { '.node': 'empty' },
    define: { __CLI_VERSION__: JSON.stringify('0.0.0-test') },
    banner: {
      js: "import { createRequire as __cjsRequire } from 'module'; const require = __cjsRequire(import.meta.url);",
    },
  });
  const job: ElectronHostJob = {
    options: {
      extensionId: 'probe-electron',
      displayName: 'Probe',
      bundlePath: h.bundle,
      extensionDir: path.join(h.tmp, 'ext', 'probe-electron'),
      dorkHome: h.dorkHome,
      isolation: {
        runtime: 'subprocess',
        net: [],
        run: [],
        resolvedRun: [],
        agents: false,
        memoryMb: 256,
      },
      dorkosPort: 1,
      bootstrapPath: h.bootstrap,
      testSeams,
    },
    probes,
  };
  const { stdout } = await promisify(execFile)(electron.path!, [host, JSON.stringify(job)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    timeout: 25_000,
  });
  return JSON.parse(stdout) as ElectronHostReport;
}

describe.skipIf(!electron.path)('isolation on Electron run-as-node', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  afterEach(async () => {
    await cleanup(h);
  });

  // Purpose: Electron's Node honours --permission in run-as-node mode, so the
  // self-check passes; and the limits are real there, not just reported.
  it('passes the self-check and enforces the same limits', async () => {
    const server = await countingServer(h);
    const config = path.join(h.dorkHome, 'config.json');
    await fs.writeFile(config, '{}');
    const { refused, reports } = await onElectron(h, [
      ['versions'],
      ['readFile', config],
      ['realExecSync'],
      ['worker'],
      ['binding'],
      ['fetch', `http://127.0.0.1:${server.port}/`],
      // node:sqlite ignores --permission (DOR-3547); --no-experimental-sqlite
      // has to hold on Electron's own Node too.
      ['sqliteGetBuiltin'],
      ['sqliteMainModule'],
      ['sqliteWrite', path.join(h.dorkHome, 'dork.db')],
    ]);
    expect(refused).toBeNull();
    const [versions, ...limits] = reports;
    expect((versions!.value as { electron: string | null }).electron).toBeTruthy();
    console.info(`[electron-run-as-node] child Node ${(versions!.value as { node: string }).node}`);
    const denied = { ok: false, code: 'ERR_ACCESS_DENIED' };
    expect(limits).toMatchObject([
      denied,
      denied,
      denied,
      denied,
      { ok: false, code: 'ERR_EXTENSION_NET_DENIED' },
      { ok: false, code: 'ERR_UNKNOWN_BUILTIN_MODULE' },
      { ok: false },
      { ok: false },
    ]);
    expect(server.count()).toBe(0);
  }, 30_000);

  // Purpose: the fail-closed path on Electron too — without the model, refused.
  it('refuses on Electron without the permission model', async () => {
    const report = await onElectron(h, [], { probes: true, omitPermission: true });
    expect(report.refused).toBe('isolation_unavailable');
  }, 30_000);
});
