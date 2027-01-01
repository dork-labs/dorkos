import { closeSync, openSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import {
  RunStartError,
  type LaneReader,
  type RunChild,
  type RunRequest,
} from '@dorkos/test-utils/run-custody';
import {
  allocatePosixSocketDirectory,
  connectPosixScope,
  openPosixGuardian,
  validateDarwinObserver,
} from '@dorkos/test-utils/run-custody/posix';
import { EVAL_SHUTDOWN_CONFIRMED } from '../../server/src/startup/shutdown/eval-contract.js';

const SHUTDOWN_MS = 15_000;
const JOIN_MS = 5_000;

async function selectObserver() {
  if (process.platform === 'linux') return;
  // Only this driver reads the observer selection. The API gets its own profile.
  const {
    DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR: directory,
    DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256: manifestSha256,
  } = process.env;
  if (!directory || !manifestSha256) throw new Error('Prepare the macOS test observer first.');
  return (await validateDarwinObserver({ directory, manifestSha256 })).path;
}

async function within<T>(operation: Promise<T>, ms: number) {
  const timer = new AbortController();
  return Promise.race([operation, delay(ms, undefined, { signal: timer.signal })]).finally(() =>
    timer.abort()
  );
}

/** Own the fixture API even if the driver vanishes while the server is blocked. */
export async function startOwnedApi(
  command: Omit<RunRequest, 'stdio'>,
  logPath: string,
  signal: AbortSignal
) {
  signal.throwIfAborted();
  const observer = await selectObserver();
  signal.throwIfAborted();
  const allocation = await allocatePosixSocketDirectory();
  const handshake = new AbortController();
  const acquisition = new AbortController();
  let main: Awaited<ReturnType<typeof openPosixGuardian>> | undefined;
  let scope: Awaited<ReturnType<typeof connectPosixScope>> | undefined;
  let child: RunChild | undefined;
  let fd: number | undefined;
  let logs: Promise<boolean> | undefined;
  let stopping: Promise<void> | undefined;

  // The API and its detached OpenCode owner have separate lifetimes. On normal
  // restart the API must confirm OpenCode shutdown before we release its group.
  async function retire(graceful: boolean, uncertain = false) {
    const failures: Error[] = [];
    if (child) {
      try {
        const exit = child.stdin?.end() && (await within(child.exit, SHUTDOWN_MS));
        if (
          graceful &&
          (!exit ||
            exit.kind !== 'exited' ||
            exit.code !== EVAL_SHUTDOWN_CONFIRMED ||
            exit.signal !== null)
        )
          failures.push(new Error('The fixture API did not confirm OpenCode shutdown.'));
      } catch (cause) {
        failures.push(new Error('The fixture shutdown channel failed.', { cause }));
      }
    }
    const deadline = Date.now() + JOIN_MS;
    try {
      if (child) {
        const receipt = await child.stopAndJoin('fixture-stop', deadline);
        if (receipt.kind !== 'cleaned-owned') uncertain = true;
        if (graceful && (await child.close).kind !== 'native-closed') uncertain = true;
        if (logs && !(await within(logs, Math.max(0, deadline - Date.now()))))
          failures.push(new Error('The fixture API log was interrupted.'));
      }
    } finally {
      scope?.close();
      main?.closeMain();
      if (fd !== undefined) {
        const file = fd;
        fd = undefined;
        closeSync(file);
      }
      if (main && (await main.join(deadline)) !== 'closed') uncertain = true;
    }
    if (uncertain || (await allocation.remove()) !== 'closed')
      failures.push(new Error('The fixture API process group could not be confirmed stopped.'));
    if (failures.length) throw new AggregateError(failures, 'OpenCode fixture retirement failed.');
  }

  async function drain(lane?: LaneReader) {
    if (!lane) return false;
    for (;;) {
      const item = await lane.read();
      if (item.kind !== 'bytes') return item.kind === 'eof';
      if (fd === undefined) return false;
      writeFileSync(fd, item.frame);
    }
  }

  // Once connected, keep the owner channels available to confirm a canceled start.
  function cancelHandshake() {
    if (!scope) handshake.abort();
    else acquisition.abort();
  }
  signal.addEventListener('abort', cancelHandshake, { once: true });
  try {
    signal.throwIfAborted();
    fd = openSync(logPath, 'wx', 0o600);
    const { directory } = allocation;
    main = await openPosixGuardian({ directory, observer, signal: handshake.signal });
    signal.throwIfAborted();
    scope = await connectPosixScope({
      directory,
      connection: main.connection,
      signal: handshake.signal,
    });
    signal.throwIfAborted();
    child = await scope.port.start(
      { ...command, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } },
      acquisition.signal
    );
    logs = Promise.all([drain(child.stdout), drain(child.stderr)]).then(
      (lanes) => lanes.every(Boolean),
      () => false
    );
    signal.throwIfAborted();
    let exited = false;
    void child.exit.then(() => {
      exited = true;
    });
    return {
      pid: child.pid,
      get exited() {
        return exited;
      },
      stop(graceful: boolean) {
        return (stopping ??= retire(graceful));
      },
    };
  } catch (error) {
    try {
      await retire(
        false,
        error instanceof RunStartError && error.outcome.cleanup?.kind === 'cleanup-uncertain'
      );
    } catch (cleanup) {
      throw new AggregateError(
        [error, cleanup],
        'The fixture API failed during startup and cleanup.',
        { cause: cleanup }
      );
    }
    throw error;
  } finally {
    signal.removeEventListener('abort', cancelHandshake);
  }
}
