/**
 * The server child's side of a start: pass on what the server says while it
 * boots, and wait for it to answer.
 *
 * A big install keeps the server from opening its port for minutes, and its
 * synchronous database work (opening it, the pre-migration snapshot, the
 * migrations) blocks this process's event loop meanwhile. So the parent judges
 * the start (`main/startup-watchdog/`), from what the server tells the hook
 * {@link installBootHook} leaves on a global: a beat every few seconds
 * (`apps/server/src/startup/boot-watch/boot-progress.ts`), and the start
 * and end of a data update (`migration-phase.ts` beside it). This process cannot
 * judge a hang: no timer here fires while the loop is blocked.
 *
 * Dependency-free apart from `shared/` for the same reason as
 * `shared/boot-timeouts.ts`: this is bundled into the child's entry.
 *
 * @module server-readiness
 */
import { STARTUP_TIMEOUT_MS } from './shared/boot-timeouts';
import { serverOrigin } from './shared/server-address';

/** Where the server finds the hook. Mirrors the server's own copy. */
export const MIGRATION_PHASE_HOOK = Symbol.for('dorkos.desktop.migrationPhase');

/** What the server tells the hook (`MigrationPhaseEvent` on the server side). */
type BootEvent = { phase: 'start' | 'end'; pending: number } | { phase: 'alive'; step?: string };

/**
 * Leave the hook the server calls while it boots: it passes each event on to
 * the parent (`alive` as `booting`, with the last boot step it names; a data
 * update's `start` and `end` as `migrating` and `migrated`). Call before
 * importing the server.
 *
 * @param send - How this process talks to its parent.
 * @param scope - Where the hook lives; `globalThis` by default.
 */
export function installBootHook(
  send: (msg: unknown) => void,
  scope: Record<symbol, unknown> = globalThis as Record<symbol, unknown>
): void {
  scope[MIGRATION_PHASE_HOOK] = (event: BootEvent) => {
    if (event.phase === 'alive') {
      send(
        typeof event.step === 'string' ? { type: 'booting', step: event.step } : { type: 'booting' }
      );
    } else if (event.phase === 'start') {
      // Sent right before the event loop blocks, and it still arrives on time:
      // on the `child_process.fork` path, `process.send` writes to the IPC pipe
      // at once (proved by `__tests__/migration-message-flush.test.ts`). The
      // UtilityProcess path (`parentPort.postMessage`) is covered only by CI's
      // desktop-smoke, which checks the shell logged the update on its
      // fresh-home boot; that proves delivery, not how early it lands.
      send({ type: 'migrating', pending: event.pending });
    } else {
      send({ type: 'migrated' });
    }
  };
}

/**
 * Poll the health endpoint until the server is responding.
 *
 * The window is the parent's overall cap ({@link STARTUP_TIMEOUT_MS}), counted
 * from later, so the parent's clearer account of a slow start always comes
 * first; it is a backstop, not the judge of a hang.
 *
 * @param port - The port the server listens on.
 * @param timeoutMs - How long to keep polling.
 */
export async function waitForServer(port: number, timeoutMs = STARTUP_TIMEOUT_MS): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const res = await fetch(`${serverOrigin(port)}/api/health`);
      if (res.ok) return;
    } catch {
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Server did not become ready in time');
}
