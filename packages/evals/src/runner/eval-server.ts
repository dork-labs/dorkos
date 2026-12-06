import type { HarnessServer } from './harness-server.js';
import type { Sandbox } from './sandbox.js';

/** Startup failed and the launcher could not confirm the server stopped. */
export class ServerBootCleanupError extends AggregateError {
  constructor(boot: unknown, stop: unknown) {
    super([boot, stop], `${String(boot)}\nEval server shutdown unconfirmed. ${String(stop)}`);
  }
}

/**
 * Own the sandbox from the first seed write through shutdown. Interrupt and
 * normal completion join the same startup and disposal, even when a launcher
 * delivers its handle late. A rejected stop leaves the sandbox untouched.
 */
export function ownEvalServer(
  sandbox: Sandbox,
  boot: (signal: AbortSignal) => Promise<HarnessServer>
) {
  const controller = new AbortController();
  const { signal } = controller;
  // Let the caller register the interrupt handler before running case code.
  const pending = Promise.resolve().then(() => {
    signal.throwIfAborted();
    return boot(signal);
  });
  let cleanup: Promise<boolean> | undefined;

  async function dispose(failed: boolean): Promise<boolean> {
    let server: HarnessServer | undefined;
    try {
      server = await pending;
    } catch (error) {
      // The server may still be using this sandbox, even if failure retention is off.
      if (error instanceof ServerBootCleanupError) return true;
      // Only our own cancellation confirms startup stopped cleanly.
      if (!signal.aborted || error !== signal.reason) failed = true;
    }
    await server?.dispose({ failed });
    await sandbox.cleanup({ failed });
    return failed;
  }

  const finish = (failed: boolean) => (cleanup ??= dispose(failed));
  return {
    ready: pending.then((server) => {
      signal.throwIfAborted();
      return server;
    }),
    finish,
    async interrupt() {
      controller.abort();
      await finish(false);
    },
  };
}
