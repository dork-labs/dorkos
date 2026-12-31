import type { Verdict } from './oracles.js';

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

function exitProblem({
  status,
  signal,
}: Pick<ProbeResult, 'status' | 'signal'>): string | undefined {
  if (signal) return `The turn ended with signal ${signal}.`;
  if (status === null) return 'The turn ended without a reported exit status.';
  if (status !== 0) return `The turn exited with code ${status}.`;
}

/**
 * A completed probe can still observe a failed turn. Keep that failure separate
 * from a launch or observation error, even when every listing verdict is unknown.
 */
export function ownedProbeFailures(result: ProbeResult): Verdict[] {
  const { error } = result;
  const detail = error
    ? processStarted(result, true) || result.start === 'unobserved'
      ? error.message
      : `The turn did not start. ${error.message}`
    : exitProblem(result);
  if (detail === undefined) return [];
  return [
    {
      id: error ? 'opencode-probe' : 'opencode-exit',
      capabilities: [],
      cites: 'specs/opencode-run-custody',
      status: 'fail',
      question: error
        ? 'Did the OpenCode probe finish?'
        : 'Did the OpenCode turn exit successfully?',
      detail,
    },
  ];
}

/** Describe how the turn ended, with no extra note for a successful exit. */
export function turnProcessNote(
  { stderr, pid, status, signal, start, error }: Omit<ProbeResult, 'stdout'>,
  timeoutMs: number,
  started = pid > 0
): string | undefined {
  let note: string | undefined;
  if (error?.code === 'ETIMEDOUT') {
    note = started
      ? `The turn reached its time limit of ${timeoutMs / 1000} seconds.`
      : 'The turn did not start before the probe reached its time limit.';
  } else if (!signal && status === null && start === 'unobserved') {
    note = 'The start of the turn could not be confirmed.';
  } else if (!signal && status === null && pid === 0 && error) {
    note = `The turn could not start. ${error.message}`;
  } else {
    note = exitProblem({ status, signal });
  }
  if (!note) return;
  return stderr ? `Note: ${note}\nstderr:\n${stderr}` : `Note: ${note}`;
}
