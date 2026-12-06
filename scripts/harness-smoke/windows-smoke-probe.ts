import { join } from 'node:path';
import type { ProbeCommand } from './harnesses.js';
import type { ProbeResult } from './probe-report.js';
import { runWindowsOwnedProbe } from './windows-owned-probe.mjs';

interface WindowsProbeHost {
  manifestSha256?: string | undefined;
  systemRoot?: string | undefined;
  windowsDirectory?: string | undefined;
}

function readHost(): WindowsProbeHost {
  // eslint-disable-next-line no-restricted-syntax -- the checkout's explicit helper receipt and two Windows system paths.
  const env = process.env;
  return {
    manifestSha256: env.GUARDIAN_MANIFEST_SHA256,
    systemRoot: env.SystemRoot,
    windowsDirectory: env.WINDIR,
  };
}

/** Run an admitted Windows OpenCode turn in the smoke fixture with its prepared process owner. */
export async function runWindowsSmokeProbe(
  probe: ProbeCommand,
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number,
  host: WindowsProbeHost = readHost(),
  run: typeof runWindowsOwnedProbe = runWindowsOwnedProbe
): Promise<ProbeResult> {
  const { manifestSha256, systemRoot, windowsDirectory } = host;
  if (manifestSha256 === undefined || !/^[a-f0-9]{64}$/.test(manifestSha256)) {
    return {
      stdout: '',
      stderr: '',
      pid: 0,
      status: null,
      signal: null,
      start: 'never-started',
      cleanup: 'never-acquired',
      error: {
        code: 'EIO',
        message: 'Prepare the Windows smoke helper and use its matching build digest.',
      },
    };
  }
  const home = env.HOME;
  if (!home) throw new Error('The smoke fixture needs an isolated home.');
  return run(
    probe,
    cwd,
    {
      ...env,
      USERPROFILE: home,
      APPDATA: join(home, 'roaming'),
      LOCALAPPDATA: join(home, 'local'),
      XDG_DATA_HOME: join(home, 'data'),
      XDG_STATE_HOME: join(home, 'state'),
      XDG_CACHE_HOME: join(home, 'cache'),
      TEMP: home,
      TMP: home,
      TMPDIR: home,
      ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }),
      ...(windowsDirectory === undefined ? {} : { WINDIR: windowsDirectory }),
    },
    timeoutMs,
    {
      manifestSha256,
      mainSignal: new globalThis.AbortController().signal,
      scopeSignal: new globalThis.AbortController().signal,
    }
  );
}
