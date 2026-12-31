import { spawnSync } from 'node:child_process';
import type { ProbeCommand, SmokeHarnessId } from './harnesses.js';
import { ownedProbe } from './owned-probe.js';
import type { ProbeResult } from './probe-report.js';
import { runWindowsSmokeProbe } from './windows-smoke-probe.js';

/** Run a probe in the fixture and hand back what it printed. */
export function runDirectProbe(
  probe: ProbeCommand,
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number
): ProbeResult {
  const result = spawnSync(probe.command, probe.args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    // Immediately close stdin so a probe can finish startup without waiting for input.
    input: '',
    shell: false,
  });
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    pid: result.pid,
    status: result.status,
    signal: result.signal,
    ...(result.error
      ? {
          error: {
            message: result.error.message,
            ...((result.error as NodeJS.ErrnoException).code === undefined
              ? {}
              : { code: (result.error as NodeJS.ErrnoException).code as string }),
          },
        }
      : {}),
  };
}

/** OpenCode probes on supported hosts need an owner after admission. */
export function selectTurnProbe(harness: SmokeHarnessId, platform = process.platform) {
  if (harness === 'opencode' && platform === 'win32') {
    return { owned: true, run: runWindowsSmokeProbe };
  }
  if (harness === 'opencode' && (platform === 'darwin' || platform === 'linux')) {
    return { owned: true, run: ownedProbe };
  }
  return { owned: false, run: runDirectProbe };
}
