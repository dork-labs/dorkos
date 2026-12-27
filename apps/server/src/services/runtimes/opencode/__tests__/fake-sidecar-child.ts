import { EventEmitter } from 'node:events';
import { vi, type Mock } from 'vitest';

/** Stdout/stderr stand-in: an EventEmitter with the `resume()` drain hook. */
class FakeStdio extends EventEmitter {
  resume: Mock<() => void> = vi.fn();
}

/** Scriptable `ChildProcess` stand-in for the sidecar: emits are driven by each test. */
export class FakeChild extends EventEmitter {
  stdout = new FakeStdio();
  stderr = new FakeStdio();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  // A successful spawn yields a real OS pid; a spawn that errors (ENOENT)
  // leaves it undefined. killChild() keys on it to know whether an 'exit' is
  // ever coming, so tests set it to undefined to model a failed spawn.
  pid: number | undefined = 4242;
  killed = false;
  kill: Mock<(signal?: NodeJS.Signals | number) => boolean> = vi.fn(() => {
    this.killed = true;
    return true;
  });

  /** Print the line that says the sidecar is listening on `url`. */
  emitReady(url = 'http://127.0.0.1:4096'): void {
    this.stdout.emit('data', Buffer.from(`opencode server listening on ${url}\n`));
  }

  /** Exit with `code`, or because of `signal`. */
  emitExit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }
}
