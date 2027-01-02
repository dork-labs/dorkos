import { randomBytes } from 'node:crypto';
import process from 'node:process';
import {
  launchWindowsGuardianFromPort,
  openWindowsOwnerChannel,
  stopWindowsGuardianFromPort,
} from '@dorkos/shared/windows-owner';
import { EVAL_SHUTDOWN_CONFIRMED } from '@dorkos/server/eval-shutdown';
import { ServerBootCleanupError } from '../eval-server.js';
import { KILL_GRACE_MS, STDERR_TAIL_BYTES } from './owned-server.js';
import type { LaunchedServer } from './types.js';

type Native = ReturnType<typeof launchWindowsGuardianFromPort>;
type Channel = ReturnType<typeof openWindowsOwnerChannel>;
type Request = Parameters<typeof launchWindowsGuardianFromPort>[0]['request'];
const protocol = { launch: launchWindowsGuardianFromPort, open: openWindowsOwnerChannel };

async function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/**
 * Private Windows eval adapter. The owning composition must validate its helper before launch.
 * The default launcher supplies a prepared guardian. The checkout build witness has its own resolver.
 *
 * @internal Exported for testing.
 */
export async function launchOwnedWindowsServer(
  request: Omit<Request, 'deadline'>,
  baseUrl: string,
  resolveHelper: () => Promise<string>,
  signal = new AbortController().signal,
  nativeProtocol = protocol
): Promise<LaunchedServer> {
  signal.throwIfAborted();
  const lifetime = new AbortController();
  const binding = {
    scopeId: randomBytes(16).toString('hex'),
    attemptId: randomBytes(16).toString('hex'),
    mainCapability: randomBytes(32),
    scopeCapability: randomBytes(32),
  };
  const channels: Channel[] = [];
  let native: Native | undefined;
  let helperSettled: Promise<void> | undefined;
  let helperPending = false;
  let disposal: Promise<void> | undefined;
  let stopDeadline: number | undefined;
  const stopEnd = () => (stopDeadline ??= Date.now() + KILL_GRACE_MS);
  async function withinStop<T>(work: Promise<T>): Promise<T> {
    void work.catch(() => undefined);
    const remaining = stopEnd() - Date.now();
    if (remaining <= 0) throw new Error('Eval server cleanup deadline expired.');
    return bounded(work, AbortSignal.timeout(remaining));
  }
  let stderr = '';
  let stderrDone = Promise.resolve();
  let stderrFinished = true;
  let terminalReport: Awaited<Native['terminal']> | undefined;
  let released: Promise<void> | undefined;
  const outputLost = () => {
    stderr = `${stderr}\nEval server output was interrupted.`.slice(-STDERR_TAIL_BYTES);
  };
  const release = () => {
    lifetime.abort();
    return (released ??= withinStop(Promise.all(channels.map((channel) => channel.closed))).then(
      () => undefined
    ));
  };
  const retire = (ordinary: boolean) =>
    (disposal ??= (async () => {
      stopEnd();
      try {
        if (helperPending && helperSettled) await withinStop(helperSettled);
        if (!native) return;
        const owned = native;
        const report = terminalReport
          ? {
              ordinary:
                ordinary &&
                request.stdio.stdin === 'pipe' &&
                terminalReport.code !== EVAL_SHUTDOWN_CONFIRMED
                  ? { kind: 'unconfirmed' }
                  : { kind: 'finished' },
              native: { kind: 'reported', result: terminalReport },
            }
          : await stopWindowsGuardianFromPort({
              deadline: stopEnd(),
              ...(ordinary && request.stdio.stdin === 'pipe'
                ? {
                    async waitForOrdinaryStop() {
                      if (!owned.stdin) throw new Error('Eval shutdown input is unavailable');
                      owned.stdin.end();
                      const terminal = await owned.terminal;
                      if (!terminal.joined || terminal.code !== EVAL_SHUTDOWN_CONFIRMED)
                        throw new Error('Eval managed shutdown was not confirmed');
                    },
                  }
                : {}),
              requestNativeStop: (remaining) => owned.stop(remaining),
            });
        if (
          report.native.kind !== 'reported' ||
          report.native.result.cleanupError !== 0 ||
          (report.native.result.acquired && !report.native.result.joined) ||
          report.ordinary.kind === 'unconfirmed'
        )
          throw new Error('Eval server cleanup could not be confirmed.');
        if (!stderrFinished) await withinStop(stderrDone);
      } finally {
        lifetime.abort();
        native?.stdout?.destroy();
        native?.stderr?.destroy();
        native?.stdin?.destroy();
        await release();
      }
    })());

  try {
    helperPending = true;
    const helperWork = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return resolveHelper();
    });
    helperSettled = helperWork.then(
      () => {
        helperPending = false;
      },
      () => {
        helperPending = false;
      }
    );
    // Preparation has only its enclosing cancellation; native handshake is a later phase.
    const helper = await bounded(helperWork, signal);
    signal.throwIfAborted();
    const deadline = Date.now() + 10_000;
    const startup = AbortSignal.any([
      signal,
      AbortSignal.timeout(Math.max(0, deadline - Date.now())),
    ]);
    startup.throwIfAborted();
    native = nativeProtocol.launch({
      helper,
      request: { ...request, deadline },
      binding,
    });
    const owned = native;
    async function drain(lane: Native['stdout'], capture: boolean) {
      if (!lane) return;
      lane.setEncoding('utf8');
      for await (const chunk of lane) {
        if (capture) stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES);
      }
    }
    void drain(owned.stdout, false).catch(outputLost);
    stderrFinished = false;
    stderrDone = drain(owned.stderr, true)
      .catch(outputLost)
      .finally(() => {
        stderrFinished = true;
      });
    // Retain rejection observations even if readiness or cancellation wins first.
    void owned.terminal.catch(() => undefined);
    if (!(await bounded(owned.ready, startup)))
      throw new Error('Windows eval guardian is unavailable');
    for (const role of ['main', 'scope'] as const) {
      channels.push(
        nativeProtocol.open({
          scopeId: binding.scopeId,
          attemptId: binding.attemptId,
          role,
          capability: role === 'main' ? binding.mainCapability : binding.scopeCapability,
          signal: lifetime.signal,
          startupSignal: startup,
        })
      );
    }
    const [identity, confirmed] = await bounded(
      Promise.all([owned.spawned, Promise.all(channels.map((channel) => channel.confirmed))]),
      startup
    );
    startup.throwIfAborted();
    if (
      !identity ||
      identity.executable !== request.executable ||
      !Number.isSafeInteger(identity.pid) ||
      identity.pid <= 0 ||
      !confirmed.every(Boolean)
    )
      throw new Error('Windows eval guardian did not confirm the selected child');
    const terminal = owned.terminal
      .then((report) => {
        terminalReport = report;
        return report;
      })
      .finally(release);
    void terminal.catch(() => undefined);
    return {
      baseUrl,
      exited: terminal.then(
        (report) => ({
          code: report.resumed && report.joined ? report.code : null,
          signal: null,
          get stderr() {
            return stderr;
          },
        }),
        (error) => ({
          code: null,
          signal: null,
          stderr: `${stderr}\nEval server exit was not observed. ${String(error)}`.slice(
            -STDERR_TAIL_BYTES
          ),
        })
      ),
      kill: () => retire(true),
    };
  } catch (error) {
    try {
      await retire(false);
    } catch (cleanupError) {
      throw new ServerBootCleanupError(error, cleanupError);
    }
    throw error;
  } finally {
    binding.mainCapability.fill(0);
    binding.scopeCapability.fill(0);
  }
}

/** Exercise the server's separate checkout builder only in the opt-in Windows witness. */
export async function launchVerifiedWindowsEvalServer(
  request: Omit<Request, 'deadline'>,
  baseUrl: string,
  artifactHome: string,
  signal?: AbortSignal
): Promise<LaunchedServer> {
  if (process.platform !== 'win32') throw new Error('Windows eval ownership requires Windows');
  const { windowsHostOwnerResolver } = await import('@dorkos/server/windows-owner');
  const resolveHelper = windowsHostOwnerResolver(artifactHome);
  if (!resolveHelper) throw new Error('Windows eval ownership is unavailable on this architecture');
  return launchOwnedWindowsServer(request, baseUrl, resolveHelper, signal);
}
