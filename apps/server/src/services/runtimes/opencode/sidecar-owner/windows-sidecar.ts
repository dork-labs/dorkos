import { randomBytes } from 'node:crypto';
import {
  launchWindowsGuardianFromPort,
  openWindowsOwnerChannel,
  stopWindowsGuardianFromPort,
} from '@dorkos/shared/windows-owner';
import type { SidecarRunChild, SidecarSpawnPort } from '../sidecar-custody.js';
import { reader } from './sidecar-output.js';
import { SIDECAR_JOIN_MS } from './timing.js';

type Native = ReturnType<typeof launchWindowsGuardianFromPort>;
type Terminal = Awaited<Native['terminal']>;
type Cleanup = Awaited<ReturnType<SidecarRunChild['stopAndJoin']>>;
type Channel = ReturnType<typeof openWindowsOwnerChannel>;

const windows = { launch: launchWindowsGuardianFromPort, open: openWindowsOwnerChannel };

function cleanupFor(report: Terminal | undefined): Cleanup {
  if (report?.cleanupError === 0) {
    if (!report.acquired) return { kind: 'never-acquired' };
    if (report.joined) return { kind: 'cleaned-owned' };
  }
  return { kind: 'cleanup-uncertain' };
}

/** Keep both owners until native retirement, including a stop during startup. */
function own(native: Native, signal: AbortSignal) {
  const lifetime = new AbortController();
  const channels: Channel[] = [];
  let stopping: Promise<Cleanup> | undefined;
  const release = () => {
    signal.removeEventListener('abort', abort);
    lifetime.abort();
  };
  const terminal = native.terminal.catch(() => undefined).finally(release);

  const stopAndJoin = (_reason: string, deadline: number) => {
    return (stopping ??= stopWindowsGuardianFromPort({
      deadline,
      requestNativeStop: async (remainingMs) => {
        const report = await native.stop(remainingMs);
        release();
        await Promise.all(channels.map((channel) => channel.closed));
        return report;
      },
    })
      .then(({ native: result }) =>
        cleanupFor(result.kind === 'reported' ? result.result : undefined)
      )
      .finally(() => {
        release();
        native.stdout?.destroy();
        native.stderr?.destroy();
      }));
  };
  const abort = () => void stopAndJoin('cancelled', Date.now() + SIDECAR_JOIN_MS);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();

  function child(pid: number): SidecarRunChild {
    return {
      pid,
      spawn: Promise.resolve({ kind: 'spawned', pid }),
      exit: terminal.then((report) =>
        report?.resumed && report.joined
          ? { kind: 'exited', code: report.code, signal: null }
          : { kind: 'unobserved' }
      ),
      close: terminal.then((report) => {
        if (!report) return { kind: 'transport-lost' };
        return report.joined
          ? { kind: 'native-closed', integrity: 'unobserved' }
          : { kind: 'unobserved' };
      }),
      stdout: reader(native.stdout),
      stderr: reader(native.stderr),
      stopAndJoin,
    };
  }

  return { signal: lifetime.signal, channels, child, stopAndJoin };
}

/** Own only managed OpenCode launches. The composition verifies the bundled helper per start. */
export function createWindowsSidecarPort(
  resolveHelper: () => Promise<string>,
  protocol = windows
): SidecarSpawnPort & { readonly managedOnly: true } {
  return {
    managedOnly: true,
    async start(request, signal) {
      const binding = {
        scopeId: randomBytes(16).toString('hex'),
        attemptId: randomBytes(16).toString('hex'),
        mainCapability: randomBytes(32),
        scopeCapability: randomBytes(32),
      };
      let owned: ReturnType<typeof own> | undefined;
      let cancel!: () => void;
      const cancelled = new Promise<undefined>((resolve) => {
        cancel = () => resolve(undefined);
      });
      signal.addEventListener('abort', cancel, { once: true });
      const timer = setTimeout(cancel, Math.max(0, request.deadline - Date.now()));
      function checkCurrent() {
        if (signal.aborted || owned?.signal.aborted || Date.now() >= request.deadline)
          throw new Error('OpenCode sidecar startup was cancelled');
      }

      try {
        checkCurrent();
        const helper = await Promise.race([resolveHelper(), cancelled]);
        checkCurrent();
        if (!helper) throw new Error('OpenCode sidecar owner is unavailable');
        const native = protocol.launch({ helper, request, binding });
        owned = own(native, signal);
        if (!(await Promise.race([native.ready, cancelled])))
          throw new Error('OpenCode sidecar owner did not start');
        checkCurrent();
        const { scopeId, attemptId } = binding;
        for (const role of ['main', 'scope'] as const) {
          owned.channels.push(
            protocol.open({
              role,
              scopeId,
              attemptId,
              capability: role === 'main' ? binding.mainCapability : binding.scopeCapability,
              signal: owned.signal,
              startupSignal: signal,
            })
          );
        }
        const started = Promise.all([
          native.spawned,
          Promise.all(owned.channels.map((channel) => channel.confirmed)),
        ]);
        const [identity, confirmed] = (await Promise.race([started, cancelled])) ?? [];
        checkCurrent();
        if (
          !identity ||
          identity.executable !== request.executable ||
          !Number.isSafeInteger(identity.pid) ||
          identity.pid <= 0 ||
          !confirmed?.every(Boolean)
        )
          throw new Error('OpenCode sidecar owner did not confirm the process');
        return owned.child(identity.pid);
      } catch (error) {
        if (!owned) throw error;
        const cleanup = await owned.stopAndJoin('startup-failed', Date.now() + SIDECAR_JOIN_MS);
        throw Object.assign(new Error('OpenCode sidecar could not be started'), {
          outcome: { cleanup },
        });
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        binding.mainCapability.fill(0);
        binding.scopeCapability.fill(0);
      }
    },
  };
}
