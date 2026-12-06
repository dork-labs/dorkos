import type { Buffer } from 'node:buffer';
import type { Readable } from 'node:stream';
import type { RunRequest } from '../index.mjs';

type Request = Pick<RunRequest, 'executable' | 'argv' | 'cwd' | 'env'> & { deadline: number };

type Terminal = {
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
};

type Clock = {
  wallNow(): number;
  monotonicNow(): number;
  setTimer(callback: () => void, delay: number): ReturnType<typeof setTimeout>;
  clearTimer(timer: ReturnType<typeof setTimeout>): void;
};

type Completion = {
  stdout: Buffer;
  stderr: Buffer;
  pid: number;
  started: 'confirmed' | 'never-started' | 'unobserved';
  cleanup: 'cleaned-owned' | 'never-acquired' | 'uncertain';
} & (
  | { kind: 'completed'; status: number }
  | { kind: 'spawn-failed'; code: 'ENOENT' | 'native-spawn-failed' }
  | {
      kind: 'incomplete';
      reason:
        | 'deadline'
        | 'main-owner-lost'
        | 'scope-owner-lost'
        | 'helper-unavailable'
        | 'output-lost'
        | 'output-limit'
        | 'terminal-unconfirmed'
        | 'cleanup-uncertain'
        | 'owners-unconfirmed'
        | 'transport-lost';
    }
);

/** Complete one admitted, source-owned fixture with exact Windows exit and independent output. */
export function runWindowsTestCompletion(
  options: {
    request: Request;
    manifestSha256: string;
    mainSignal: AbortSignal;
    scopeSignal: AbortSignal;
    cleanupDeadline?: number;
  },
  transport?: {
    clock?: Clock;
    resolveHelper(manifestSha256: string): Promise<string>;
    launch(options: {
      helper: string;
      request: Omit<Request, 'deadline'> & {
        stdio: { stdin: 'ignore'; stdout: 'pipe'; stderr: 'pipe' };
      };
      binding: {
        scopeId: string;
        attemptId: string;
        mainCapability: Buffer;
        scopeCapability: Buffer;
      };
      startupMs: number;
    }): {
      ready: Promise<boolean>;
      spawned: Promise<{ pid: number; executable: string } | undefined>;
      terminal: Promise<Terminal>;
      stdout: Readable | null;
      stderr: Readable | null;
      stop(remainingMs: number): Promise<Terminal>;
    };
    open(options: {
      role: 'main' | 'scope';
      scopeId: string;
      attemptId: string;
      capability: Buffer;
      signal: AbortSignal;
    }): { confirmed: Promise<boolean>; close(): Promise<void> };
  }
): Promise<Completion>;
