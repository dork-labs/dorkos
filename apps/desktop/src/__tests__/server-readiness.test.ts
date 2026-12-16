/**
 * The child passes on what the server says while it boots, under the symbol the
 * server uses, and its own wait outlasts a slow start. Only the network
 * (`fetch`) and the clock are faked.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBootHook, waitForServer } from '../server-readiness';

const MADE_UP_PORT = 45_999;

/** The hook as the server sees it, plus what it sent the parent. */
function hooked() {
  const sent: unknown[] = [];
  const scope: Record<symbol, unknown> = {};
  installBootHook((msg) => sent.push(msg), scope);
  const hook = scope[Symbol.for('dorkos.desktop.migrationPhase')] as (
    event: Record<string, unknown>
  ) => void;
  return { sent, scope, hook };
}

beforeEach(() => {
  vi.useFakeTimers();
  // The server never answers in these tests until one says so.
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection refused')));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('installBootHook', () => {
  it('passes each boot event on to the parent', () => {
    const { sent, hook } = hooked();

    hook({ phase: 'alive' });
    hook({ phase: 'alive', step: 'database opened' });
    hook({ phase: 'start', pending: 2, total: 4, firstBoot: true });
    hook({ phase: 'in-worker' });
    hook({ phase: 'step', step: 2, total: 4, name: 'update' });
    hook({ phase: 'heartbeat', elapsedMs: 5_000 });
    hook({ phase: 'updated' });
    // The update's end comes with the server listening; `ready` says that.
    hook({ phase: 'end' });
    hook({ phase: 'failed', step: 4, total: 4, error: 'EADDRINUSE', changed: true });
    const migration = { index: 12, total: 40, tag: '0042_agent_ids' };
    hook({ phase: 'failed', step: 2, total: 4, error: 'no such table', changed: false, migration });
    // A start with nothing to update.
    hook({ phase: 'boot-step', name: 'check-chats' });
    hook({ phase: 'boot-failed', name: 'check-chats', error: 'EADDRINUSE' });

    expect(sent).toEqual([
      { type: 'booting' },
      { type: 'booting', step: 'database opened' },
      { type: 'migrating', total: 4, firstBoot: true },
      { type: 'migration-in-worker' },
      { type: 'migration-step', step: 2, total: 4 },
      { type: 'migration-heartbeat', elapsedMs: 5_000 },
      { type: 'migrated' },
      { type: 'migration-failed', step: 4, total: 4, error: 'EADDRINUSE', changed: true },
      // The migration it stopped in travels only when there was one.
      {
        type: 'migration-failed',
        step: 2,
        total: 4,
        error: 'no such table',
        changed: false,
        migration,
      },
      { type: 'boot-step', name: 'check-chats' },
      { type: 'boot-failed', name: 'check-chats', error: 'EADDRINUSE' },
    ]);
  });

  it('is reached by the server under the same symbol, and forwards its real boot and update', async () => {
    // The server's real callers, its real worker, over a real database two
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
      dataUpdateSteps: { starting(): void; finished(): void };
    }>('../../../server/src/startup/boot-watch/migration-phase.ts');
    const { createBootProgress } = await vi.importActual<{
      createBootProgress: (options: {
        scope: Record<symbol, unknown>;
        log: (line: string) => void;
      }) => { start(): void; ready(): void };
    }>('../../../server/src/startup/boot-watch/boot-progress.ts');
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
      const { sent, scope } = hooked();
      const boot = createBootProgress({ scope, log: () => undefined });

      boot.start();
      await server.updateDataOnBoot({ db, dbPath, backupsDir: path.join(home, 'backups'), scope });
      server.dataUpdateSteps.starting();
      server.dataUpdateSteps.finished();
      boot.ready();
      db.$client.close();

      const said = sent as Array<{ type: string }>;
      expect(said[0]).toEqual({ type: 'booting', step: 'start' });
      expect(said.at(-1)).toMatchObject({ type: 'booting' });
      expect(
        said.filter((msg) => msg.type !== 'migration-heartbeat' && msg.type !== 'booting')
      ).toEqual([
        { type: 'migrating', total: 4, firstBoot: false },
        { type: 'migration-step', step: 1, total: 4 },
        { type: 'migration-step', step: 2, total: 4 },
        { type: 'migration-in-worker' },
        { type: 'migrated' },
        { type: 'migration-step', step: 3, total: 4 },
        { type: 'migration-step', step: 4, total: 4 },
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('waitForServer', () => {
  it('keeps waiting through a 25-minute start', async () => {
    const outcome = waitForServer(MADE_UP_PORT).then(
      () => 'ready',
      (err: Error) => err.message
    );

    await vi.advanceTimersByTimeAsync(25 * 60_000);
    vi.mocked(fetch).mockResolvedValue({ ok: true } as Response);
    await vi.advanceTimersByTimeAsync(200);

    expect(await outcome).toBe('ready');
  });
});
