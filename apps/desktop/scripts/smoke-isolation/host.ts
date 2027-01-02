import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { IsolatedExtensionHost } from '../../../server/src/services/extensions/isolation/isolated-host';

/**
 * The half of the isolated-extension smoke that runs ON the packaged helper binary.
 * `index.ts` bundles this file and starts it with `ELECTRON_RUN_AS_NODE=1`,
 * passing the packaged `extension-child.cjs`. It prints one summary line, or exits 1.
 */

/** A probe bundle: CommonJS, exactly what the compiler emits for a server entry. */
const PROBE_BUNDLE = `
'use strict';
const fs = require('fs');
async function attempt(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, code: (e && e.code) || (e && e.cause && e.cause.code) || null, message: String(e && e.message) }; }
}
exports.probes = {
  versions: () => attempt(() => ({ node: process.versions.node, electron: process.versions.electron || null })),
  readFile: (p) => attempt(() => fs.readFileSync(p, 'utf8')),
  readdir: (p) => attempt(() => fs.readdirSync(p).length),
  fetch: (url) => attempt(async () => (await fetch(url)).status),
};
`;

/** A probe's report. */
interface Report {
  ok: boolean;
  value?: unknown;
  code?: string | null;
  message?: string;
}

/**
 * Fork the packaged extension child through the real host and try its limits.
 *
 * @param child - The packaged `extension-child.cjs`.
 * @returns A one-line summary for the smoke log.
 */
async function proveIsolation(child: string): Promise<string> {
  // The point of running here: the same Electron on both ends of the channel.
  if (!process.versions.electron) {
    throw new Error('The isolation witness must run on the packaged Electron helper, not Node.');
  }
  const helper = process.execPath;
  const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dorkos-smoke-isolation-')));
  const dorkHome = path.join(tmp, '.dork');
  const bundle = path.join(tmp, 'probe.js');
  writeFileSync(bundle, PROBE_BUNDLE);
  const logs: string[] = [];
  let accepted = 0;
  const server = net.createServer((socket) => {
    accepted++;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  const host = new IsolatedExtensionHost({
    extensionId: 'smoke-isolation',
    displayName: 'Smoke isolation',
    bundlePath: bundle,
    extensionDir: tmp,
    dorkHome,
    isolation: {
      runtime: 'subprocess',
      net: [],
      run: [],
      resolvedRun: [],
      agents: false,
      memoryMb: 128,
    },
    dorkosPort: 1,
    bootstrapPath: child,
    execPath: helper,
    electronRunAsNode: true,
    logger: {
      info: (m) => logs.push(m),
      warn: (m) => logs.push(m),
      error: (m) => logs.push(m),
    },
    testSeams: { probes: true },
  });
  try {
    const started = await host.start();
    if (!started.ok) {
      throw new Error(
        `The packaged app could not start an isolated extension with its limits on ` +
          `(${started.code}). If the self-check failed, Electron's Node ignored --permission in ` +
          `run-as-node mode — report it; do not weaken the check.\n${logs.join('\n')}`
      );
    }
    const versions = (await host.probe('versions')) as Report;
    const electron =
      (versions.value as { electron: string | null; node: string } | undefined) ?? null;
    if (!electron?.electron) {
      throw new Error(`The isolated child did not run on Electron: ${JSON.stringify(versions)}`);
    }
    const read = (await host.probe('readFile', path.join(dorkHome, 'config.json'))) as Report;
    if (read.ok || read.code !== 'ERR_ACCESS_DENIED') {
      throw new Error(`Reading DorkOS's data directory was not denied: ${JSON.stringify(read)}`);
    }
    // Node's permission tree once exposed '/' to three grants across roots
    // (this smoke found it); the run-folder layout keeps it shut.
    const root = (await host.probe('readdir', '/')) as Report;
    if (root.ok || root.code !== 'ERR_ACCESS_DENIED') {
      throw new Error(`Listing / was not denied: ${JSON.stringify(root)}`);
    }
    const fetched = (await host.probe('fetch', `http://127.0.0.1:${port}/`)) as Report;
    if (fetched.ok || fetched.code !== 'ERR_EXTENSION_NET_DENIED' || accepted !== 0) {
      throw new Error(
        `An undeclared connection was not refused: ${JSON.stringify(fetched)}, ${accepted} accepted`
      );
    }
    return `Electron ${electron.electron} (Node ${electron.node}) on ${path.basename(helper)}: self-check passed, data dir read and / listing denied, undeclared connection refused`;
  } finally {
    await host.stop();
    await new Promise((resolve) => server.close(resolve));
    rmSync(tmp, { recursive: true, force: true });
  }
}

proveIsolation(process.argv[2] ?? '').then(
  (summary) => console.log(summary),
  (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  }
);
