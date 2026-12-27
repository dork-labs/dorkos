import { EventEmitter } from 'node:events';
import { vi, type Mock } from 'vitest';
import { LOGIN_SHELL_PATH_MARKER } from '../../shared/login-shell-path';
import { MockServerProcess, type SpawnOptions } from './server-child-mock';

/**
 * Test double for `node:child_process`, mounted via
 * `vi.mock('node:child_process', () => import('./child-process-mock'))`.
 *
 * Covers the dev spawn path (`fork` under tsx) and the question to the login
 * shell (`spawn`, see `login-shell/probe.ts`). Every forked child is recorded in
 * {@link forkedChildren} in spawn order, so a test can drive the first child's
 * exit and then inspect the replacement a restart spawned.
 */

/** Every child `fork()` has returned, in spawn order. */
export const forkedChildren: MockServerProcess[] = [];

/** When set, `fork()` throws it — models a spawn failure. */
let forkError: Error | null = null;
/** Whether {@link forkError} keeps applying after the first throw. */
let forkErrorIsPersistent = false;

/** Make the next `fork()` call throw. */
export function failNextFork(err: Error): void {
  forkError = err;
  forkErrorIsPersistent = false;
}

/**
 * Make every `fork()` call throw — models a failure no retry can get past,
 * such as another server already holding the data directory.
 */
export function failEveryFork(err: Error): void {
  forkError = err;
  forkErrorIsPersistent = true;
}

export const fork = vi.fn((entry: string, _args: string[], options: SpawnOptions) => {
  if (forkError) {
    const err = forkError;
    if (!forkErrorIsPersistent) forkError = null;
    throw err;
  }
  const child = new MockServerProcess(entry, options);
  forkedChildren.push(child);
  return child;
});

/**
 * What a login shell prints when it exports `vars`: the marked `env -0` dump,
 * with the noise an rc file makes around it.
 */
export function shellOutput(...vars: string[]): string {
  const dump = vars.map((entry) => `${entry}\0`).join('');
  return (
    `nvm: using node v22.14.0\n${LOGIN_SHELL_PATH_MARKER}${dump}` +
    `${LOGIN_SHELL_PATH_MARKER}\n(anaconda3) `
  );
}

/** An ordinary shell that exports nothing a test cares about. */
const PLAIN_SHELL = shellOutput('PATH=/usr/bin');

/** What the next login shells do: print this, fail to start, or (`null`) hang. */
let shellBehaviour: string | Error | null = PLAIN_SHELL;

/**
 * Decide what every login shell started from now on does.
 *
 * @param behaviour - What it prints before exiting, the error that kept it from
 *   starting, or `null` for one that hangs.
 */
export function setLoginShell(behaviour: string | Error | null): void {
  shellBehaviour = behaviour;
}

/** Every login shell that was started, in order; a test can answer a hung one. */
export const loginShells: MockLoginShell[] = [];

/** A login shell being asked for its environment (`main/login-shell/probe.ts`). */
export class MockLoginShell extends EventEmitter {
  readonly stdout: EventEmitter & { setEncoding: Mock; destroy: Mock } = Object.assign(
    new EventEmitter(),
    {
      setEncoding: vi.fn(),
      destroy: vi.fn(),
    }
  );
  readonly unref: Mock = vi.fn();
  /** Past any real process id, so killing its group can never hit one. */
  readonly pid = 999_999_999;

  /** Print `stdout` and exit. */
  answer(stdout: string): void {
    this.stdout.emit('data', stdout);
    this.emit('close', 0);
  }
}

/** Test double for `spawn`, used only to ask the login shell. */
export const spawn = vi.fn((_command: string, _args: string[], _options: unknown) => {
  const shell = new MockLoginShell();
  const behaviour = shellBehaviour;
  loginShells.push(shell);
  if (behaviour !== null) {
    queueMicrotask(() => {
      if (typeof behaviour === 'string') shell.answer(behaviour);
      else shell.emit('error', behaviour);
    });
  }
  return shell;
});

/**
 * Test double for `execFileSync`, used only by
 * `@dorkos/shared/process-liveness`'s `processStartTime` — the corroboration
 * `buildServerEnv` (DOR-552) runs against this process's own pid when it
 * captures `DORKOS_PARENT_STARTED_AT`. A real `ps -o lstart=` invocation is
 * exactly what {@link execFileSync} in `../process-liveness.test.ts` (in
 * `packages/shared`) exercises against a real process; here the concern is
 * only "does `buildServerEnv` forward what it got", so a fixed, parseable
 * `lstart`-shaped line is enough and keeps this suite off real OS behavior.
 */
export const execFileSync = vi.fn(
  (_command: string, _args: string[], _options: unknown): string => 'Mon Jan  1 00:00:00 2024\n'
);

/** Reset all mock state between tests — call from `beforeEach`. */
export function resetChildProcessMock(): void {
  forkedChildren.length = 0;
  forkError = null;
  forkErrorIsPersistent = false;
  fork.mockClear();
  loginShells.length = 0;
  shellBehaviour = PLAIN_SHELL;
  spawn.mockClear();
  execFileSync.mockClear();
}
