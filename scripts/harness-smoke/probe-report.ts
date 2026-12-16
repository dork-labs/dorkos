/** The output and process facts returned by a smoke probe. */
export interface ProbeResult {
  stdout: string;
  stderr: string;
  pid: number;
  status: number | null;
  signal: NodeJS.Signals | null;
  /** Whether the owner confirmed a start or could establish that none happened. */
  start?: 'confirmed' | 'never-started' | 'unobserved';
  /** Keep the fixture when an acquired probe cannot be joined. */
  cleanup?: 'cleaned-owned' | 'never-acquired' | 'uncertain';
  error?: { message: string; code?: string };
}

/**
 * An owned probe can time out in setup. Only a native PID proves it started.
 * For spawnSync, a timeout means the process ran. Free Claude probes can
 * report useful startup evidence before that deadline.
 */
export function processStarted(
  result: Pick<ProbeResult, 'error'> & { pid?: number },
  owned = false
): boolean {
  return owned
    ? (result.pid ?? 0) > 0
    : result.error === undefined || result.error.code === 'ETIMEDOUT';
}

/** Describe how the turn ended, with no extra note for a successful exit. */
export function turnProcessNote(
  { stderr, pid, status, signal, start, error }: Omit<ProbeResult, 'stdout'>,
  timeoutMs: number,
  started = pid > 0
): string | undefined {
  let note: string;
  if (error?.code === 'ETIMEDOUT') {
    note = started
      ? `The turn reached its time limit of ${timeoutMs / 1000} seconds.`
      : 'The turn did not start before the probe reached its time limit.';
  } else if (signal) {
    note = `The turn ended with signal ${signal}.`;
  } else if (status !== null) {
    if (status === 0) return;
    note = `The turn exited with code ${status}.`;
  } else if (start === 'unobserved') {
    note = 'The start of the turn could not be confirmed.';
  } else if (pid === 0 && error) {
    note = `The turn could not start. ${error.message}`;
  } else {
    note = 'The turn ended without a reported exit status.';
  }
  return stderr ? `Note: ${note}\nstderr:\n${stderr}` : `Note: ${note}`;
}
