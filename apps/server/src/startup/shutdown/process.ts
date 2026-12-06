import process from 'node:process';
import { createSignalShutdown } from '../../lib/shutdown-signal.js';
import { EVAL_SHUTDOWN_ARGUMENT, EVAL_SHUTDOWN_CONFIRMED } from './eval-contract.js';

/** Register the normal process shutdown and the explicitly owned eval input. */
export function registerProcessShutdown(
  shutdownServices: (onOpenCodeStopped?: () => void) => Promise<void>
): void {
  const fromEval = process.argv[2] === EVAL_SHUTDOWN_ARGUMENT;
  let requestedByEval = false;
  let openCodeStopped = false;
  function requestEvalShutdown() {
    requestedByEval = true;
    void shutdown();
  }
  const shutdown = createSignalShutdown(
    async () => {
      if (fromEval) process.stdin.off('end', requestEvalShutdown);
      await shutdownServices(() => {
        openCodeStopped = true;
      });
    },
    {
      exit: (code) =>
        process.exit(
          code === 0 && requestedByEval && openCodeStopped ? EVAL_SHUTDOWN_CONFIRMED : code
        ),
    }
  );
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  if (fromEval) process.stdin.once('end', requestEvalShutdown).resume();
}
