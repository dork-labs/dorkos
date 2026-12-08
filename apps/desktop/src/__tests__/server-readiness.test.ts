/**
 * The child passes on what the server says while it boots, under the symbol the
 * server uses, and its own wait outlasts a slow start. Only the network
 * (`fetch`) and the clock are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBootHook, waitForServer } from '../server-readiness';

const MADE_UP_PORT = 45_999;

/** The hook as the server sees it, plus what it sent the parent. */
function hooked() {
  const sent: unknown[] = [];
  const scope: Record<symbol, unknown> = {};
  installBootHook((msg) => sent.push(msg), scope);
  const hook = scope[Symbol.for('dorkos.desktop.migrationPhase')] as (event: unknown) => void;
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
    hook({ phase: 'start', pending: 2 });
    hook({ phase: 'end', pending: 2 });

    expect(sent).toEqual([
      { type: 'booting' },
      { type: 'booting', step: 'database opened' },
      { type: 'migrating', pending: 2 },
      { type: 'migrated' },
    ]);
  });

  it('is reached by the server under the same symbol, with the same events', async () => {
    // The server's real callers. Imported by path, like
    // `server-entry-shutdown.test.ts`, so desktop's tsc does not trace the server.
    const server = await vi.importActual<{
      beginMigrationPhase: (db: unknown, scope: Record<symbol, unknown>) => () => void;
    }>('../../../server/src/startup/boot-watch/migration-phase.ts');
    const { createBootProgress } = await vi.importActual<{
      createBootProgress: (options: {
        scope: Record<symbol, unknown>;
        log: (line: string) => void;
      }) => { start(): void; ready(): void };
    }>('../../../server/src/startup/boot-watch/boot-progress.ts');
    const { createDb } = await vi.importActual<{ createDb: (file: string) => unknown }>(
      '../../../../packages/db/src/index.ts'
    );
    const { sent, scope } = hooked();

    const boot = createBootProgress({ scope, log: () => undefined });
    boot.start();
    server.beginMigrationPhase(createDb(':memory:'), scope)();
    boot.ready();

    expect(sent).toEqual([
      { type: 'booting', step: 'start' },
      { type: 'migrating', pending: expect.any(Number) },
      { type: 'migrated' },
      { type: 'booting', step: 'start' },
    ]);
    expect((sent[1] as { pending: number }).pending).toBeGreaterThan(0);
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
