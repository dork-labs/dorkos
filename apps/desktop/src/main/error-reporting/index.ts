import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { sendExceptionEvent } from '@dorkos/shared/error-report';

import { readDesktopEnv } from '../../env';
import { resolveDataDirectory } from '../dork-home';
import { readUserConfig } from '../user-config';
import { createDesktopErrorReporter, type DesktopErrorReporter } from './reporter';

/**
 * Crash reports from the desktop app's own main process (DOR-5012).
 *
 * The server reports its own crashes; before this, an error in the shell
 * around it (window, tray, updater, IPC) reached only the log file. Now it is
 * reported through the same opt-in, the same shared scrubber and the same
 * dorkos.ai ingest as the server's, as surface `desktop`. Electron's own
 * `crashReporter` stays off: it uploads native minidumps, which this
 * allowlist cannot scrub.
 *
 * Two calls wire it: {@link reportMainProcessError} from the main process's
 * error listeners (`server-process.ts`), and
 * {@link startDesktopErrorReporting} once the environment the server child
 * gets is known (`server-spawn.ts`). Until then a crash is held, never sent.
 *
 * @module main/error-reporting
 */

/** File under the data directory holding the install's anonymous id (the server's `lib/instance-id`). */
const INSTANCE_ID_FILENAME = 'telemetry-install-id';

let reporter: DesktopErrorReporter | undefined;

/** The one reporter, made on first use so importing this reads nothing. */
function getReporter(): DesktopErrorReporter {
  reporter ??= createDesktopErrorReporter({
    version: app.getVersion(),
    environment: app.isPackaged ? 'production' : 'development',
    appPath: app.getAppPath(),
    os: `${process.platform}-${process.arch}`,
    readConfig: () => readUserConfig(resolveDataDirectory()),
    readInstanceId: () => readInstanceId(resolveDataDirectory()),
    send: sendExceptionEvent,
  });
  return reporter;
}

/** The install id the server made, or `undefined` when there is none yet. */
function readInstanceId(dorkHome: string): string | undefined {
  try {
    return fs.readFileSync(path.join(dorkHome, INSTANCE_ID_FILENAME), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Report an error the main process did not handle. Sends nothing unless the
 * person turned crash reports on. Never throws.
 *
 * @param error - The thrown value or rejection reason.
 */
export function reportMainProcessError(error: unknown): void {
  try {
    void getReporter().capture(error);
  } catch {
    // Reporting must never add a crash of its own.
  }
}

/**
 * Consent can be read now: send any held crash if crash reports are on, and
 * report from here on. Called with the kill switches the login shell exports,
 * exactly as the server child gets them.
 *
 * @param shellTelemetryEnv - The child's telemetry env (`resolveChildTelemetryEnv`).
 */
export function startDesktopErrorReporting(shellTelemetryEnv: Record<string, string>): void {
  try {
    void getReporter().start({ ...readDesktopEnv(), ...shellTelemetryEnv });
  } catch {
    // Reporting must never stop the server from starting.
  }
}
