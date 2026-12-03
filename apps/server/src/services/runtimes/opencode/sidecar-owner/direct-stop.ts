import type { ChildProcess } from 'node:child_process';

/** Stop the legacy direct child, retaining its original platform and escalation behavior. */
export async function stopDirectSidecar(
  child: ChildProcess,
  graceMs: number,
  now = false
): Promise<void> {
  // Nothing to reap when the child already exited, or when spawn failed so no
  // OS process ever existed (`pid` undefined means no 'exit' will ever fire,
  // so awaiting one would hang). Returning here keeps this safe to await.
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  if (now) {
    signalGroup(child, 'SIGKILL');
    await exited;
    return;
  }
  signalGroup(child, 'SIGTERM');
  const escalation = setTimeout(() => {
    signalGroup(child, 'SIGKILL');
  }, graceMs);
  await exited;
  clearTimeout(escalation);
}

/**
 * Signal the sidecar's whole process group (it is spawned detached, so its pid
 * leads one), falling back to the child alone where there is no group.
 */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (process.platform !== 'win32' && child.pid !== undefined) {
      process.kill(-child.pid, signal);
      return;
    }
  } catch {
    // No such group (already gone, or not a leader): signal the child itself.
  }
  child.kill(signal);
}
