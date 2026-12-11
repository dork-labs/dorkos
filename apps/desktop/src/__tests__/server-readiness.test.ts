/**
 * The child's own boot window leaves data-update time out, and the hook it
 * leaves is the one the server calls. Only the network (`fetch`) and the clock
 * are faked.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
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

    hook({ phase: 'start', pending: 2, total: 3, firstBoot: false });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    hook({ phase: 'end' });
    expect(sent).toEqual([{ type: 'migrating', total: 3, firstBoot: false }, { type: 'migrated' }]);

    // Still inside the boot window: the update did not use it up.
    await vi.advanceTimersByTimeAsync(SERVER_READY_TIMEOUT_MS - 5_000);
    vi.mocked(fetch).mockResolvedValue({ ok: true } as Response);
    await vi.advanceTimersByTimeAsync(200);
    expect(await outcome).toBe('ready');
  });

  it("forwards each step, heartbeat and failure as the shell's message", () => {
    const { sent, hook } = hooked();

    hook({ phase: 'start', pending: 2, total: 3, firstBoot: false });
    hook({ phase: 'step', step: 1, total: 3, name: 'backup' });
    hook({ phase: 'heartbeat', elapsedMs: 5_000 });
    hook({ phase: 'failed', step: 2, total: 3, error: 'SQLITE_FULL' });

    expect(sent).toEqual([
      { type: 'migrating', total: 3, firstBoot: false },
      { type: 'migration-step', step: 1, total: 3 },
      { type: 'migration-heartbeat', elapsedMs: 5_000 },
      { type: 'migration-failed', step: 2, total: 3, error: 'SQLITE_FULL' },
    ]);
  });

  it("tells the shell when it is a new install's first start", () => {
    const { sent, hook } = hooked();

    hook({ phase: 'start', pending: 244, total: 244, firstBoot: true });

    expect(sent).toEqual([{ type: 'migrating', total: 244, firstBoot: true }]);
  });

  it('is reached by the server under the same symbol, and forwards its real update', async () => {
    // The server's real caller, its real worker, over a real database two
    // migrations behind. Imported by path, like `server-entry-shutdown.test.ts`,
    // so desktop's tsc does not trace the server.
    vi.useRealTimers();
    const server = await vi.importActual<{
      updateDataOnBoot: (input: {
        db: unknown;
        dbPath: string;
        backupsDir: string;
        scope: Record<symbol, unknown>;
      }) => Promise<void>;
    }>('../../../server/src/startup/steps/boot-upgrades/migration-phase.ts');
    const { createDb, runMigrations, migrationsFolder } = await vi.importActual<{
      createDb: (file: string) => { $client: { close(): void } };
      runMigrations: (db: unknown, folder: string) => void;
      migrationsFolder: () => string;
    }>('../../../../packages/db/src/index.ts');
    const home = mkdtempSync(path.join(tmpdir(), 'desktop-seam-'));
    try {
      const older = path.join(home, 'migrations');
      cpSync(migrationsFolder(), older, { recursive: true });
      const journalPath = path.join(older, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: unknown[] };
      journal.entries = journal.entries.slice(0, -2);
      writeFileSync(journalPath, JSON.stringify(journal));
      const dbPath = path.join(home, 'dork.db');
      const db = createDb(dbPath);
      runMigrations(db, older);
      const clock = createMigrationClock();
      const sent: Array<{ type: string }> = [];
      const scope: Record<symbol, unknown> = {};
      installMigrationPhaseHook(clock, (msg) => sent.push(msg as { type: string }), scope);

      await server.updateDataOnBoot({ db, dbPath, backupsDir: path.join(home, 'backups'), scope });
      db.$client.close();

      expect(sent.filter((msg) => msg.type !== 'migration-heartbeat')).toEqual([
        { type: 'migrating', total: 3, firstBoot: false },
        { type: 'migration-step', step: 1, total: 3 },
        { type: 'migration-step', step: 2, total: 3 },
        { type: 'migration-step', step: 3, total: 3 },
        { type: 'migrated' },
      ]);
      expect(clock.totalMs(Date.now())).toBeGreaterThan(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
