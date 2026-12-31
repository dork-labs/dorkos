import { fork } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import type { SidecarRunChild, SidecarSpawnPort } from '../sidecar-custody.js';
import { reader } from './sidecar-output.js';
import { SIDECAR_JOIN_MS } from './timing.js';

type Cleanup = Awaited<ReturnType<SidecarRunChild['stopAndJoin']>>;
type Spawned = Awaited<SidecarRunChild['spawn']>;
type Exit = Awaited<SidecarRunChild['exit']>;
type Close = Awaited<SidecarRunChild['close']>;
type AnchorEvent =
  | { kind: 'online' }
  | { kind: 'spawned'; pid: number }
  | { kind: 'spawn-failed' }
  | { kind: 'exited'; code: number | null; signal: string | null };

/** The child entry emitted beside the server in both production bundles. */
export const POSIX_SIDECAR_CHILD = 'opencode-sidecar-owner.cjs';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function until<T>(work: Promise<T>, deadline: number): Promise<T | undefined> {
  const timer = new AbortController();
  return Promise.race([
    work,
    delay(Math.max(0, deadline - Date.now()), undefined, { signal: timer.signal }),
  ]).finally(() => timer.abort());
}

/**
 * After reaping the anchor, require the kernel to confirm that its group is gone.
 * Darwin can briefly deny this check while it reaps the remaining members.
 * @internal
 */
export async function waitForGroupAbsence(
  pid: number,
  deadline: number,
  platform = process.platform,
  observe: (group: number, signal: 0) => boolean = process.kill
): Promise<boolean> {
  while (Date.now() < deadline) {
    try {
      // Signal zero only observes. The anchor alone can stop its group.
      observe(-pid, 0);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ESRCH') return Date.now() < deadline;
      if (platform !== 'darwin' || code !== 'EPERM') return false;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await delay(Math.min(25, remaining));
  }
  return false;
}

/** Start a dedicated POSIX group whose live anchor outlasts sidecar exit. */
export function createPosixSidecarPort(resolveAnchor: () => Promise<string>): SidecarSpawnPort {
  return {
    async start(request, signal) {
      const file = await resolveAnchor();
      if (signal.aborted || Date.now() >= request.deadline)
        throw new Error('OpenCode sidecar startup was cancelled');
      const anchor = fork(file, [], {
        execArgv: [],
        env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
        cwd: request.cwd,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      const spawn = deferred<Spawned | undefined>();
      const exit = deferred<Exit>();
      const close = deferred<Close>();
      const anchorExit = deferred<boolean>();
      let authorized = false;
      let nativeExit = false;
      let stopping: Promise<Cleanup> | undefined;
      const send = (event: object) => {
        if (anchor.connected)
          anchor.send(event, (error) => {
            if (error && anchor.connected) anchor.disconnect();
          });
      };
      const stopAndJoin = (reason: string, deadline: number): Promise<Cleanup> => {
        return (stopping ??= (async (): Promise<Cleanup> => {
          if (authorized) {
            send({ kind: 'stop', immediate: reason === 'immediate-recycle' });
          } else {
            // Stop before readiness of the private channel without racing a stop message.
            if (anchor.connected) anchor.disconnect();
            anchor.stdout?.resume();
            anchor.stderr?.resume();
          }
          if (!(await until(anchorExit.promise, deadline))) return { kind: 'cleanup-uncertain' };
          if (!anchor.pid || (await waitForGroupAbsence(anchor.pid, deadline))) {
            anchor.stdout?.destroy();
            anchor.stderr?.destroy();
            return { kind: 'cleaned-owned' };
          }
          return { kind: 'cleanup-uncertain' };
        })());
      };
      const abort = () => {
        void stopAndJoin(String(signal.reason), Date.now() + SIDECAR_JOIN_MS);
      };
      anchor.on('message', (event: AnchorEvent) => {
        if (!event || typeof event !== 'object') return;
        if (event.kind === 'online' && !authorized && !signal.aborted && !stopping) {
          authorized = true;
          // Only the real sidecar receives its planned environment.
          send({ kind: 'start', ...request });
        } else if (event.kind === 'spawned' && authorized && !stopping) {
          if (Number.isSafeInteger(event.pid) && event.pid > 0) spawn.resolve(event);
        } else if (event.kind === 'spawn-failed') {
          spawn.resolve(undefined);
        } else if (event.kind === 'exited') {
          nativeExit = true;
          exit.resolve(event);
        }
      });
      anchor.once('error', () => {
        spawn.resolve(undefined);
        if (!anchor.pid) anchorExit.resolve(true);
      });
      anchor.once('exit', () => {
        spawn.resolve(undefined);
        exit.resolve({ kind: 'unobserved' });
        anchorExit.resolve(true);
      });
      anchor.once('close', () => {
        signal.removeEventListener('abort', abort);
        close.resolve(
          nativeExit ? { kind: 'native-closed', integrity: 'unobserved' } : { kind: 'unobserved' }
        );
      });
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      const acquired = await until(spawn.promise, request.deadline);
      if (!acquired || signal.aborted) {
        // There is no manager reader when acquisition itself failed.
        anchor.stdout?.resume();
        anchor.stderr?.resume();
        const cleanup = await stopAndJoin(String(signal.reason), Date.now() + SIDECAR_JOIN_MS);
        throw Object.assign(new Error('OpenCode sidecar could not be started'), {
          outcome: { cleanup },
        });
      }
      return {
        pid: acquired.pid,
        spawn: Promise.resolve(acquired),
        exit: exit.promise,
        close: close.promise,
        stdout: reader(anchor.stdout),
        stderr: reader(anchor.stderr),
        stopAndJoin,
      };
    },
  };
}
