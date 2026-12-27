/**
 * Server entry point for the desktop app's server process.
 *
 * Runs in either:
 * - Electron UtilityProcess (production) — IPC via process.parentPort
 * - child_process.fork via tsx (development) — IPC via process.send
 */

/**
 * Ambient shadow for `@dorkos/server`.
 *
 * The dynamic `import('@dorkos/server')` below exists purely to trigger the
 * module's side effect (starting the Express server) — its exports are
 * never used. `@dorkos/server`'s package.json maps its `.` export straight
 * to TypeScript source, so without this shadow `tsc` traces the entire
 * server source tree as part of this program, which compiles under a
 * different `tsconfig.json` (module/moduleResolution) than this app's and
 * produces spurious cross-program type errors unrelated to the desktop app.
 */
declare module '@dorkos/server';

import path from 'node:path';
import {
  applyExtraCaCerts,
  shareCompanyCertificatesWithAgents,
  COMPANY_CERTIFICATES_STATUS,
  readCompanyCertificatesPath,
} from './extra-ca-certs';
import { exitWhenOrphaned } from './orphan-watchdog';
import { applyLoginShellEnv, type LoginShellEnvMessage } from './shared/login-shell-env';
import { takeSharingCardKey } from './server-card-key';
import { installBootHook, waitForServer } from './server-readiness';

// Mark this file as a module so the ambient declaration above and the
// top-level helpers below stay file-scoped instead of leaking into the
// global scope of the whole program.
export {};

/**
 * The data directory whose `config.json` names the company certificates.
 *
 * The same answer as `main/dork-home.ts`'s `resolveDataDirectory`, reached from
 * inside the child. In a packaged app `DORK_HOME` is always the one the main
 * process set when it forked this process (`buildServerEnv` overwrites
 * whatever the launching environment exported), so an exported variable can
 * not move it. The certificate path itself is read from that file, never from
 * the environment, which is what keeps `launchctl setenv` from choosing what
 * this process trusts (DOR-3361). In dev, `DORK_HOME` passes through and the
 * fallback is the project-local `<cwd>/.temp/.dork` the main process uses too.
 */
function serverDataDirectory(): string {
  // eslint-disable-next-line no-restricted-syntax -- in the server child, env is how the main process names the data folder
  return process.env.DORK_HOME ?? path.join(process.cwd(), '.temp', '.dork');
}

/** Send a message to the parent process (works in both UtilityProcess and fork). */
function sendToParent(msg: unknown): void {
  if (process.parentPort) {
    // Electron UtilityProcess
    process.parentPort.postMessage(msg);
  } else if (process.send) {
    // child_process.fork
    process.send(msg);
  } else {
    throw new Error('server-entry must run inside a UtilityProcess or child_process.fork');
  }
}

/** Listen for messages from the parent process. */
function onParentMessage(handler: (msg: unknown) => void): void {
  if (process.parentPort) {
    // UtilityProcess: messages arrive as MessageEvent with .data
    process.parentPort.on('message', (event) => handler(event.data));
  } else {
    // child_process.fork: messages arrive directly
    process.on('message', handler);
  }
}

/** Whether a parent message is `{ type }`. */
function isMessage(msg: unknown, type: string): boolean {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'type' in msg &&
    (msg as { type: unknown }).type === type
  );
}

async function main() {
  // Before the server opens any connection: a company network's certificates,
  // which the fused app binary no longer reads by itself (DOR-3361), and only
  // from the file a person set. The server reports the result in Settings.
  const companyCertificates = applyExtraCaCerts({
    file: readCompanyCertificatesPath(serverDataDirectory()),
  });
  (globalThis as Record<symbol, unknown>)[COMPANY_CERTIFICATES_STATUS] = companyCertificates;
  shareCompanyCertificatesWithAgents(companyCertificates);
  exitWhenOrphaned();
  // eslint-disable-next-line no-restricted-syntax -- in the server child, env is how the main process hands over the port
  const port = Number(process.env.DORKOS_PORT);

  // Before the import: the server starts booting, and may migrate, before it resolves.
  installBootHook(sendToParent);

  // Import triggers server start — the server reads DORKOS_PORT and DORK_HOME from env
  await import('@dorkos/server');

  // Verify server is actually responding
  await waitForServer(port);

  // Signal to main process that server is ready, with the per-launch
  // sharing-card key: its mint leaves the global here, so no other code in
  // this process can call it later (`server-card-key.ts`).
  const sharingCardKey = takeSharingCardKey();
  sendToParent({ type: 'ready', ...(sharingCardKey ? { sharingCardKey } : {}) });

  // Listen for shutdown signal from main process
  let shutdownRequested = false;
  onParentMessage((msg) => {
    // The login shell answered after this server started. Messages wait for
    // this listener, so one sent while booting is not lost.
    if (isMessage(msg, 'login-shell-env')) {
      // eslint-disable-next-line no-restricted-syntax -- agents inherit this environment, so this is where a late PATH has to land
      applyLoginShellEnv(msg as LoginShellEnvMessage, process.env);
      return;
    }
    // The window signs in by itself (F3): the server's mint lives in this
    // process, under a global it sets only when the desktop app runs it.
    if (isMessage(msg, 'mint-sign-in-code')) {
      const mint = (globalThis as Record<symbol, unknown>)[
        Symbol.for('dorkos.desktop.mintSignInCode')
      ] as (() => string | null) | undefined;
      sendToParent({ type: 'sign-in-code', code: mint ? mint() : null });
      return;
    }
    if (
      msg &&
      typeof msg === 'object' &&
      'type' in msg &&
      (msg as { type: string }).type === 'shutdown' &&
      !shutdownRequested
    ) {
      // The server's signal handler joins runtime/computer cleanup before exit.
      // Repeated IPC must not become the second signal that forces an early exit.
      shutdownRequested = true;
      // A restart or an update install: the next start counts it as one
      // someone asked for (`funnel-state.ts` leaves the note on a global).
      if ((msg as { restart?: unknown }).restart === true) {
        const note = (globalThis as Record<symbol, unknown>)[
          Symbol.for('dorkos.desktop.noteRestartRequested')
        ];
        try {
          if (typeof note === 'function') note();
        } catch {
          // Telemetry must never stand between the server and its shutdown.
        }
      }
      process.emit('SIGTERM');
    }
  });
}

main().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});
