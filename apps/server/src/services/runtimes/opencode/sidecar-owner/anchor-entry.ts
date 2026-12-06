/** One POSIX sidecar group and the private channel to the server that owns it. */
import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { SIDECAR_SHUTDOWN_GRACE_MS } from './timing.js';

type Start = {
  kind: 'start';
  executable: string;
  argv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  deadline: number;
};
type Command = Start | { kind: 'stop'; immediate: boolean };

/** Verify from inside this live process before it can start or stop a group. */
async function ownsGroup(): Promise<boolean> {
  try {
    if (process.platform === 'linux') {
      const stat = await readFile('/proc/self/stat', 'utf8');
      const [, , group, session] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return Number(group) === process.pid && Number(session) === process.pid;
    }
    if (process.platform !== 'darwin') return false;
    const { stdout } = await promisify(execFile)(
      '/bin/ps',
      ['-p', String(process.pid), '-o', 'pgid='],
      { timeout: 1_000, env: { LC_ALL: 'C' } }
    );
    return Number(stdout.trim()) === process.pid;
  } catch {
    return false;
  }
}

async function run(): Promise<void> {
  // Only a DorkOS server fork supplies the private IPC channel.
  if (!process.connected || !process.send) return;
  let authorized = false;
  let stopped = false;
  let escalation: ReturnType<typeof setTimeout> | undefined;
  const tell = (event: object) => {
    if (process.connected) process.send?.(event, () => {});
  };
  const escalate = () => {
    clearTimeout(escalation);
    // The anchor still owns its current group. Never signal a remembered group number.
    process.kill(0, 'SIGKILL');
  };
  const stop = (immediate = false) => {
    if (!authorized) {
      stopped = true;
      if (process.connected) process.disconnect?.();
      return;
    }
    if (immediate) {
      escalate();
      return;
    }
    if (stopped) return;
    stopped = true;
    escalation = setTimeout(escalate, SIDECAR_SHUTDOWN_GRACE_MS);
    process.kill(0, 'SIGTERM');
  };
  process.on('SIGTERM', () => stop());
  process.once('disconnect', () => stop());

  if (!(await ownsGroup()) || stopped || !process.connected) {
    if (process.connected) process.disconnect?.();
    return;
  }
  process.on('message', (value: Command) => {
    if (!value || typeof value !== 'object') return;
    if (value.kind === 'stop') {
      stop(value.immediate === true);
      return;
    }
    if (value.kind !== 'start' || stopped || authorized || !process.connected) return;
    if (
      typeof value.executable !== 'string' ||
      !value.executable ||
      typeof value.cwd !== 'string' ||
      !isAbsolute(value.cwd) ||
      !Number.isSafeInteger(value.deadline) ||
      Date.now() >= value.deadline
    ) {
      stop();
      return;
    }
    authorized = true;
    try {
      const child = spawn(value.executable, value.argv, {
        cwd: value.cwd,
        env: value.env,
        stdio: ['ignore', 'inherit', 'inherit'],
      });
      child.once('spawn', () => tell({ kind: 'spawned', pid: child.pid }));
      child.once('error', () => {
        tell({ kind: 'spawn-failed' });
        stop();
      });
      child.once('exit', (code, signal) => {
        tell({ kind: 'exited', code, signal });
        stop();
      });
    } catch {
      tell({ kind: 'spawn-failed' });
      stop();
    }
  });
  tell({ kind: 'online' });
}

void run();
