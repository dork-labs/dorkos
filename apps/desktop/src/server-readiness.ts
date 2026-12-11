/**
 * The server child's side of a start: pass on what the server says while it
 * boots, and wait for it to answer.
 *
 * A big install keeps the server from opening its port for minutes, and its
 * synchronous database work (opening it, the boot work after it) blocks this
 * process's event loop meanwhile. So the parent judges the start
 * (`main/startup-watchdog/`, and `main/data-update/watch.ts` for a data
 * update), from what the server tells the hook {@link installBootHook} leaves
 * on a global: a beat every few seconds
 * (`apps/server/src/startup/boot-watch/boot-progress.ts`), and a data update's
 * start, each step, a heartbeat every 5 s, and its end or failure
 * (`migration-phase.ts` beside it), or, with no update, the names of the last
 * two steps. This process cannot judge a hang: no timer
 * here fires while the loop is blocked.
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

/**
 * What the server tells the hook: a structural copy of its `MigrationPhaseEvent`.
 * A data update's `step` is 1-based, one of four (backup, update, checking open
 * chats, starting), sent as each starts. A start with no update names only
 * the last two (`boot-step`), and where it stopped (`boot-failed`).
 */
type BootEvent =
  | { phase: 'alive'; step?: string }
  | { phase: 'start'; pending: number; total: number; firstBoot: boolean }
  | { phase: 'in-worker' }
  | { phase: 'step'; step: number; total: number; name: string }
  | { phase: 'heartbeat'; elapsedMs: number }
  | { phase: 'updated' }
  | { phase: 'end' }
  | {
      phase: 'failed';
      step: number;
      total: number;
      error: string;
      changed?: boolean;
      migration?: MigrationPosition;
    }
  | { phase: 'boot-step'; name: string }
  | { phase: 'boot-failed'; name: string; error: string };

/** The migration a failed update stopped in, for Copy details; only when it stopped inside one. */
interface MigrationPosition {
  index: number;
  total: number;
  tag: string;
}

/**
 * Leave the hook the server calls while it boots: it passes each event on to
 * the parent (`alive` as `booting`, with the last boot step it names; a data
 * update's events as `migrating`, `migration-in-worker`, `migration-step`,
 * `migration-heartbeat`, `migrated` once the data is updated, and
 * `migration-failed`; with no update, `boot-step` and `boot-failed`). The update's `end` is not passed on: it comes as the
 * server listens, and the parent hears `ready` from this process soon after.
 * Call before importing the server.
 *
 * @param send - How this process talks to its parent.
 * @param scope - Where the hook lives; `globalThis` by default.
 */
export function installBootHook(
  send: (msg: unknown) => void,
  scope: Record<symbol, unknown> = globalThis as Record<symbol, unknown>
): void {
  scope[MIGRATION_PHASE_HOOK] = (event: BootEvent) => {
    switch (event.phase) {
      case 'alive':
        send(
          typeof event.step === 'string'
            ? { type: 'booting', step: event.step }
            : { type: 'booting' }
        );
        return;
      case 'start':
        // Arrives at once even if the event loop then blocks: on the
        // `child_process.fork` path, `process.send` writes to the IPC pipe
        // straight away (proved by `__tests__/migration-message-flush.test.ts`).
        // The UtilityProcess path (`parentPort.postMessage`) is covered only by
        // CI's desktop-smoke, which checks the shell logged the update on its
        // fresh-home boot; that proves delivery, not how early it lands.
        // `firstBoot`: a new install's empty database, which needs no window.
        send({ type: 'migrating', total: event.total, firstBoot: event.firstBoot === true });
        return;
      case 'in-worker':
        // Heartbeats follow from here on; a main-thread update sends none.
        send({ type: 'migration-in-worker' });
        return;
      case 'step':
        send({ type: 'migration-step', step: event.step, total: event.total });
        return;
      case 'heartbeat':
        send({ type: 'migration-heartbeat', elapsedMs: event.elapsedMs });
        return;
      case 'updated':
        // The migrations committed; the boot's own steps (3 and 4) follow.
        send({ type: 'migrated' });
        return;
      case 'end':
        return;
      case 'boot-step':
        send({ type: 'boot-step', name: event.name });
        return;
      case 'boot-failed':
        send({ type: 'boot-failed', name: event.name, error: event.error });
        return;
      case 'failed':
        send({
          type: 'migration-failed',
          step: event.step,
          total: event.total,
          error: event.error,
          changed: event.changed === true,
          ...(event.migration && { migration: event.migration }),
        });
        return;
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
