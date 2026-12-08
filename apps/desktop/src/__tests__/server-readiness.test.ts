/**
 * The child's own boot window leaves data-update time out, and the hook it
 * leaves is the one the server calls. Only the network (`fetch`) and the clock
 * are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVER_READY_TIMEOUT_MS } from '../shared/boot-timeouts';
import {
  createMigrationClock,
  installMigrationPhaseHook,
  waitForServer,
} from '../server-readiness';

const MADE_UP_PORT = 45_999;

/** The hook as the server sees it, plus what it sent the parent. */
function hooked() {
  const clock = createMigrationClock();
  const sent: unknown[] = [];
  const scope: Record<symbol, unknown> = {};
  installMigrationPhaseHook(clock, (msg) => sent.push(msg), scope);
  const hook = scope[Symbol.for('dorkos.desktop.migrationPhase')] as (
    event: Record<string, unknown>
  ) => void;
  return { clock, sent, hook };
}

beforeEach(() => {
  vi.useFakeTimers();
  // The server never answers in these tests.
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection refused')));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('waitForServer', () => {
  it('leaves a ten-minute data update out of the boot window', async () => {
    const { clock, sent, hook } = hooked();
    const waiting = waitForServer(MADE_UP_PORT, clock);
    const outcome = waiting.then(
      () => 'ready',
      (err: Error) => err.message
    );

    hook({ phase: 'start', pending: 2, total: 3 });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    hook({ phase: 'end' });
    expect(sent).toEqual([{ type: 'migrating', total: 3 }, { type: 'migrated' }]);

    // Still inside the boot window: the update did not use it up.
    await vi.advanceTimersByTimeAsync(SERVER_READY_TIMEOUT_MS - 5_000);
    vi.mocked(fetch).mockResolvedValue({ ok: true } as Response);
    await vi.advanceTimersByTimeAsync(200);
    expect(await outcome).toBe('ready');
  });

  it("forwards each step, heartbeat and failure as the shell's message", () => {
    const { sent, hook } = hooked();

    hook({ phase: 'start', pending: 2, total: 3 });
    hook({ phase: 'step', step: 1, total: 3, name: 'backup' });
    hook({ phase: 'heartbeat', elapsedMs: 5_000 });
    hook({ phase: 'failed', step: 2, total: 3, error: 'SQLITE_FULL' });

    expect(sent).toEqual([
      { type: 'migrating', total: 3 },
      { type: 'migration-step', step: 1, total: 3 },
      { type: 'migration-heartbeat', elapsedMs: 5_000 },
      { type: 'migration-failed', step: 2, total: 3, error: 'SQLITE_FULL' },
    ]);
  });

  it('is reached by the server under the same symbol, with the same event', async () => {
    // The server's real caller over a real database. Imported by path, like
    // `server-entry-shutdown.test.ts`, so desktop's tsc does not trace the server.
    const server = await vi.importActual<{
      beginMigrationPhase: (db: unknown, scope: Record<symbol, unknown>) => () => void;
    }>('../../../server/src/startup/steps/boot-upgrades/migration-phase.ts');
    const { createDb } = await vi.importActual<{ createDb: (file: string) => unknown }>(
      '../../../../packages/db/src/index.ts'
    );
    const clock = createMigrationClock();
    const sent: unknown[] = [];
    const scope: Record<symbol, unknown> = {};
    installMigrationPhaseHook(clock, (msg) => sent.push(msg), scope);

    server.beginMigrationPhase(createDb(':memory:'), scope)();

    expect(sent).toEqual([{ type: 'migrating', total: expect.any(Number) }, { type: 'migrated' }]);
    expect((sent[0] as { total: number }).total).toBeGreaterThan(0);
  });
});
