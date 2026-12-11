/**
 * The server child's wait for its own server, with data-update time left out.
 *
 * The server's pre-migration backup and its migrations can take minutes on a
 * big install. The server calls the hook {@link installMigrationPhaseHook}
 * leaves on a global as the update starts, as each step starts, every 5 s while
 * it runs, and when it ends or fails
 * (`apps/server/src/startup/steps/boot-upgrades/migration-phase.ts`), so the
 * clock pauses for the update and the parent hears each report as it happens.
 * The parent alone times the update (`MIGRATION_LIVENESS_MS`,
 * `MIGRATION_TIMEOUT_MS`).
 *
 * Dependency-free apart from `shared/` for the same reason as
 * `shared/boot-timeouts.ts`: this is bundled into the child's entry.
 *
 * @module server-readiness
 */
import { SERVER_READY_TIMEOUT_MS } from './shared/boot-timeouts';
import { serverOrigin } from './shared/server-address';

/** Where the server finds the hook. Mirrors the server's own copy. */
export const MIGRATION_PHASE_HOOK = Symbol.for('dorkos.desktop.migrationPhase');

/**
 * What the server tells the hook: a structural copy of its `MigrationPhaseEvent`.
 * `step` is 1-based and sent as each step starts; `total` counts the backup when
 * one is taken.
 */
type MigrationPhaseEvent =
  | { phase: 'start'; pending: number; total: number; firstBoot: boolean }
  | { phase: 'step'; step: number; total: number; name: string }
  | { phase: 'heartbeat'; elapsedMs: number }
  | { phase: 'end' }
  | { phase: 'failed'; step: number; total: number; error: string };

/** Boot time with data updates taken out. */
export interface MigrationClock {
  /** A data update started. */
  start(): void;
  /** The data update ended. */
  end(): void;
  /** All time spent updating up to `now`, the current update included. */
  totalMs(now: number): number;
}

/** Make a {@link MigrationClock} that has seen no update yet. */
export function createMigrationClock(): MigrationClock {
  let since: number | null = null;
  let finishedMs = 0;
  return {
    start() {
      if (since === null) since = Date.now();
    },
    end() {
      if (since === null) return;
      finishedMs += Date.now() - since;
      since = null;
    },
    totalMs(now) {
      return finishedMs + (since === null ? 0 : now - since);
    },
  };
}

/**
 * Leave the hook the server calls during its data update: it moves the clock
 * and forwards each event to the parent as the shell's message
 * (`migrating`, `migration-step`, `migration-heartbeat`, `migrated`,
 * `migration-failed`). Call before importing the server.
 *
 * @param clock - The clock {@link waitForServer} reads.
 * @param send - How this process talks to its parent.
 * @param scope - Where the hook lives; `globalThis` by default.
 */
export function installMigrationPhaseHook(
  clock: MigrationClock,
  send: (msg: unknown) => void,
  scope: Record<symbol, unknown> = globalThis as Record<symbol, unknown>
): void {
  scope[MIGRATION_PHASE_HOOK] = (event: MigrationPhaseEvent) => {
    switch (event.phase) {
      case 'start':
        clock.start();
        // Arrives at once even if the event loop then blocks: on the
        // `child_process.fork` path, `process.send` writes to the IPC pipe
        // straight away (proved by `__tests__/migration-message-flush.test.ts`).
        // The UtilityProcess path (`parentPort.postMessage`) is covered only by
        // CI's desktop-smoke, which checks the shell logged the update on its
        // fresh-home boot; that proves delivery, not how early it lands.
        // `firstBoot`: a new install's empty database, which needs no window.
        send({ type: 'migrating', total: event.total, firstBoot: event.firstBoot === true });
        return;
      case 'step':
        send({ type: 'migration-step', step: event.step, total: event.total });
        return;
      case 'heartbeat':
        send({ type: 'migration-heartbeat', elapsedMs: event.elapsedMs });
        return;
      case 'end':
        clock.end();
        send({ type: 'migrated' });
        return;
      case 'failed':
        clock.end();
        send({
          type: 'migration-failed',
          step: event.step,
          total: event.total,
          error: event.error,
        });
        return;
    }
  };
}

/**
 * Poll the health endpoint until the server is responding.
 *
 * The window rationale lives on {@link SERVER_READY_TIMEOUT_MS}; time spent in a
 * data update is left out of it.
 *
 * @param port - The port the server listens on.
 * @param clock - The data-update clock the hook moves.
 * @param timeoutMs - The boot window, data updates excluded.
 */
export async function waitForServer(
  port: number,
  clock: MigrationClock,
  timeoutMs = SERVER_READY_TIMEOUT_MS
): Promise<void> {
  const startedAt = Date.now();
  const updatingAtStart = clock.totalMs(startedAt);
  for (;;) {
    const now = Date.now();
    if (now - startedAt - (clock.totalMs(now) - updatingAtStart) >= timeoutMs) {
      throw new Error('Server did not become ready in time');
    }
    try {
      const res = await fetch(`${serverOrigin(port)}/api/health`);
      if (res.ok) return;
    } catch {
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
