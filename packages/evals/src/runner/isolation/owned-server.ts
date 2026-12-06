import { setTimeout as delay } from 'node:timers/promises';
import { EVAL_SHUTDOWN_CONFIRMED } from '@dorkos/server/eval-shutdown';
import {
  RunStartError,
  type LaneReader,
  type RunChild,
  type RunRequest,
} from '@dorkos/test-utils/run-custody';
import { ServerBootCleanupError } from '../eval-server.js';
import type { LaunchedServer } from './types.js';

/** Shared upper bound on the server's stderr tail. */
export const STDERR_TAIL_BYTES = 8_192;
/** Time to confirm an immediate server stop. */
export const KILL_GRACE_MS = 5_000;
const FORCE_STOP_RESERVE_MS = 1_000;

type Owners = Pick<
  typeof import('@dorkos/test-utils/run-custody/posix'),
  'allocatePosixSocketDirectory' | 'openPosixGuardian' | 'connectPosixScope'
>;

async function requestShutdown(child: RunChild, deadline: number): Promise<boolean> {
  if (!child.stdin?.end()) return false;
  const timer = new AbortController();
  const exit = await Promise.race([
    child.exit,
    delay(Math.max(0, deadline - Date.now() - FORCE_STOP_RESERVE_MS), undefined, {
      signal: timer.signal,
    }),
  ]).finally(() => timer.abort());
  return exit?.kind === 'exited' && exit.code === EVAL_SHUTDOWN_CONFIRMED && exit.signal === null;
}

/** Keep the main pipe in this runner and a separate authenticated scope per server. */
export async function launchOwnedServer(
  request: RunRequest,
  baseUrl: string,
  signal = new AbortController().signal,
  observer?: string,
  owners?: Owners
): Promise<LaunchedServer> {
  signal.throwIfAborted();
  const api = owners ?? (await import('@dorkos/test-utils/run-custody/posix'));
  signal.throwIfAborted();
  const allocation = await api.allocatePosixSocketDirectory();
  const { directory } = allocation;
  const handshake = new AbortController();
  const acquisition = new AbortController();
  let main: Awaited<ReturnType<Owners['openPosixGuardian']>> | undefined;
  let scope: Awaited<ReturnType<Owners['connectPosixScope']>> | undefined;
  let child: RunChild | undefined;
  let deadline: number | undefined;
  let disposal: Promise<void> | undefined;

  function cancelStartup() {
    deadline = Date.now() + KILL_GRACE_MS;
    // Once connected, the port cancels acquisition and needs both peers to confirm cleanup.
    if (!scope) handshake.abort();
    else acquisition.abort(signal.reason);
  }
  async function retire(
    uncertain: boolean,
    requestManagedShutdown = false,
    stderrDone?: Promise<void>
  ) {
    const end = deadline ?? Date.now() + KILL_GRACE_MS;
    try {
      if (child) {
        if (requestManagedShutdown && !(await requestShutdown(child, end))) uncertain = true;
        const joined = await child.stopAndJoin('eval-disposal', end);
        if (joined.kind !== 'cleaned-owned') uncertain = true;
        // Exit and join arrive on control. Final bytes may still be on the stderr socket.
        if (stderrDone) {
          const timer = new AbortController();
          await Promise.race([
            stderrDone,
            delay(Math.max(0, end - Date.now()), undefined, { signal: timer.signal }).then(
              outputLost
            ),
          ]).finally(() => timer.abort());
        }
      }
    } finally {
      scope?.close();
      main?.closeMain();
      if (main && (await main.join(end)) !== 'closed') uncertain = true;
    }
    if (uncertain || (await allocation.remove()) !== 'closed')
      throw new Error('Eval server cleanup could not be confirmed.');
  }
  signal.addEventListener('abort', cancelStartup, { once: true });
  try {
    signal.throwIfAborted();
    main = await api.openPosixGuardian({ directory, observer, signal: handshake.signal });
    signal.throwIfAborted();
    scope = await api.connectPosixScope({
      directory,
      connection: main.connection,
      signal: handshake.signal,
      graceMs: 0,
    });
    signal.throwIfAborted();
    child = await scope.port.start(request, acquisition.signal);
    signal.throwIfAborted();
  } catch (error) {
    const uncertain =
      error instanceof RunStartError && error.outcome.cleanup?.kind === 'cleanup-uncertain';
    // A failed acquisition already used the port's stop budget.
    if (uncertain) deadline ??= Date.now();
    try {
      await retire(uncertain);
    } catch (stopError) {
      throw new ServerBootCleanupError(signal.aborted ? signal.reason : error, stopError);
    }
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancelStartup);
  }

  let stderr = '';
  const outputLost = () => {
    stderr = `${stderr}\nEval server output was interrupted.`.slice(-STDERR_TAIL_BYTES);
  };
  async function drain(lane: LaneReader | undefined, capture: boolean) {
    if (!lane) return;
    const decoder = new TextDecoder();
    for (;;) {
      const next = await lane.read();
      if (next.kind === 'error') return outputLost();
      if (next.kind === 'eof') break;
      if (capture)
        stderr = (stderr + decoder.decode(next.frame, { stream: true })).slice(-STDERR_TAIL_BYTES);
    }
    if (capture) stderr = (stderr + decoder.decode()).slice(-STDERR_TAIL_BYTES);
  }
  void drain(child.stdout, false).catch(outputLost);
  const stderrDone = drain(child.stderr, true).catch(outputLost);
  return {
    baseUrl,
    exited: child.exit.then((fact) => ({
      code: fact.kind === 'exited' ? fact.code : null,
      signal: fact.kind === 'exited' ? (fact.signal as NodeJS.Signals | null) : null,
      get stderr() {
        return fact.kind === 'exited' ? stderr : `${stderr}\nEval server exit was not observed.`;
      },
    })),
    // The server can exit while its ordinary descendants are still running.
    kill: () => (disposal ??= retire(false, request.stdio.stdin === 'pipe', stderrDone)),
  };
}
