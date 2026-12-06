/** Standalone smoke result projection for a verified Windows test guardian. */
import { runWindowsTestCompletion } from '../../packages/test-utils/src/run-custody/windows/completion.mjs';
import { WINDOWS_STOP_LIMIT_MS } from '../../packages/test-utils/src/run-custody/windows/guardian-timing.mjs';

/**
 * Run one explicitly prepared fixture using the smoke runner's result shape.
 * Retain the cleanup outcome separately so the fixture owner can decide whether to remove it.
 * @param {import('./harnesses.js').ProbeCommand} probe
 * @param {string} cwd
 * @param {Record<string, string>} env
 * @param {number} timeoutMs
 * @param {{ manifestSha256: string, mainSignal: AbortSignal, scopeSignal: AbortSignal }} selection
 * @returns {Promise<import('./probe-report.js').ProbeResult & { cleanup: 'cleaned-owned' | 'never-acquired' | 'uncertain' }>}
 */
export async function runWindowsOwnedProbe(probe, cwd, env, timeoutMs, selection) {
  const deadline = Date.now() + timeoutMs;
  const completion = await runWindowsTestCompletion({
    ...selection,
    request: { executable: probe.command, argv: probe.args, cwd, env, deadline },
    cleanupDeadline: deadline + WINDOWS_STOP_LIMIT_MS,
  });
  const result = {
    stdout: completion.stdout.toString('utf8'),
    stderr: completion.stderr.toString('utf8'),
    pid: completion.pid,
    status: completion.kind === 'completed' ? completion.status : null,
    signal: null,
    start: completion.started,
    cleanup: completion.cleanup,
  };
  if (completion.kind === 'completed') return result;

  const error = { code: 'EIO', message: 'The probe could not be observed.' };
  if (completion.kind === 'spawn-failed' && completion.code === 'ENOENT') {
    error.code = 'ENOENT';
    error.message = 'The selected executable was not found.';
  } else if (completion.kind === 'incomplete' && completion.reason === 'helper-unavailable') {
    error.message = 'Prepare the Windows smoke helper and use its matching build digest.';
  } else if (completion.kind === 'incomplete' && completion.reason === 'output-limit') {
    error.code = 'ENOBUFS';
    error.message = 'The probe exceeded the output limit.';
  } else if (
    completion.kind === 'incomplete' &&
    completion.reason === 'deadline' &&
    completion.pid > 0 &&
    completion.cleanup === 'cleaned-owned'
  ) {
    error.code = 'ETIMEDOUT';
    error.message = 'The probe reached its time limit.';
  }
  return { ...result, error };
}
