import type { Buffer } from 'node:buffer';
import type { Readable, Writable } from 'node:stream';

interface Attempt {
  scopeId: string;
  attemptId: string;
}

interface Terminal {
  kind: 'terminal';
  outcome:
    | 'never-acquired'
    | 'spawn-failed'
    | 'completed'
    | 'stopped'
    | 'main-owner-lost'
    | 'scope-owner-lost'
    | 'failed';
  acquired: boolean;
  resumed: boolean;
  joined: boolean;
  error: number;
  cleanupError: number;
  code: number | null;
}

/** Start the caller-verified helper with piped sidecar output and a finite startup deadline. */
export function launchWindowsGuardianFromPort(options: {
  helper: string;
  request: {
    executable: string;
    argv: readonly string[];
    cwd: string;
    env: Readonly<NodeJS.ProcessEnv>;
    stdio: { stdin: 'ignore' | 'pipe'; stdout: 'pipe'; stderr: 'pipe' };
    deadline: number;
  };
  binding: Attempt & { mainCapability: Buffer; scopeCapability: Buffer };
}): {
  ready: Promise<boolean>;
  spawned: Promise<{ pid: number; executable: string } | undefined>;
  terminal: Promise<Terminal>;
  stdin: Writable | null;
  stdout: Readable | null;
  stderr: Readable | null;
  stop(waitMs?: number): Promise<Terminal>;
};

/** Keep one owner connected until it closes or its lifetime signal ends. */
export function openWindowsOwnerChannel(
  options: Attempt & {
    role: 'main' | 'scope';
    capability: Buffer;
    signal: AbortSignal;
    startupSignal?: AbortSignal;
  }
): {
  admitted: Promise<boolean>;
  confirmed: Promise<boolean>;
  closed: Promise<void>;
  close(): Promise<void>;
};

type Unconfirmed = { kind: 'unconfirmed'; error: unknown };

/** Bound ordinary shutdown and the native terminal observation by one stop deadline. */
export function stopWindowsGuardianFromPort(options: {
  deadline: number;
  waitForOrdinaryStop?: () => Promise<unknown>;
  requestNativeStop(remainingMs: number): Promise<Terminal>;
}): Promise<{
  ordinary: { kind: 'not-requested' | 'finished' } | Unconfirmed;
  native: { kind: 'reported'; result: Terminal } | Unconfirmed;
}>;
