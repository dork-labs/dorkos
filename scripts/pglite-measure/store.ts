/**
 * Open the spike's PGlite store in one of the four write settings (architect's sync ruling,
 * 2026-11-26), and hook a real disk sync into PGlite's Node file system when asked.
 *
 * - `A`: as shipped (`fsync` off, PGlite's default `-F`).
 * - `B`: `fsync` on, no hook: Postgres asks for syncs, PGlite 0.5.8 answers each with nothing.
 * - `C`: `fsync` on, hook, `synchronous_commit` on: a real sync at every commit.
 * - `D`: `fsync` on, hook, `synchronous_commit` off: real syncs, but not at every commit. A hard
 *   stop loses acknowledged commits: single-user PGlite has no WAL writer (ruling 2).
 * - `E`: `fsync` on, hook, `synchronous_commit` on, WAL syncs deferred: each commit writes its WAL
 *   out of the process, a WAL sync is noted and done only before the next data-file sync, and the
 *   harness checkpoints on a timer ({@link CHECKPOINT_EVERY_MS}). The judged setting.
 *
 * The hook edits no file of PGlite. It adds an `fsync` to the Emscripten NODEFS stream
 * operations PGlite exposes on its module, which calls `fs.fsyncSync` on the real descriptor, and
 * sets `wal_sync_method=fsync` because PGlite's `fdatasync` is hard-wired to return 0.
 */
import { closeSync, fsyncSync, openSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

/** The write settings of the two sync rulings. */
export type SyncSetting = 'A' | 'B' | 'C' | 'D' | 'E';

/**
 * Real sync calls the hook made, since the store opened. `walDeferred` counts WAL syncs setting E
 * noted and did not do; `walFlushed` counts those it did later, before a data file's sync;
 * `order` is the last 64 real syncs, `w` for WAL and `d` for data, oldest first.
 */
export const syncCounter = {
  calls: 0,
  walDeferred: 0,
  walFlushed: 0,
  walGone: 0,
  lastSyncAt: 0,
  longestGapMs: 0,
  order: [] as string[],
  errors: [] as string[],
};

function countSync(kind: 'w' | 'd'): void {
  const now = Date.now();
  if (syncCounter.lastSyncAt) {
    syncCounter.longestGapMs = Math.max(syncCounter.longestGapMs, now - syncCounter.lastSyncAt);
  }
  syncCounter.lastSyncAt = now;
  syncCounter.calls += 1;
  syncCounter.order.push(kind);
  if (syncCounter.order.length > 64) syncCounter.order.shift();
}

const DEFAULT_START = [
  '--single',
  '-F',
  '-O',
  '-j',
  '-c',
  'search_path=public',
  '-c',
  'exit_on_error=false',
  '-c',
  'log_checkpoints=false',
  '-c',
  'max_worker_processes=0',
  '-c',
  'max_parallel_workers=0',
  '-c',
  'max_parallel_workers_per_gather=0',
  '-c',
  'io_method=sync',
  '-c',
  'max_parallel_maintenance_workers=0',
];

/** How often the harness checkpoints a setting-E store; a power cut can lose this much. */
export const CHECKPOINT_EVERY_MS = Number(process.env.PGLITE_CHECKPOINT_MS ?? 5_000);

/** PGlite's start settings for one write setting. Checked against PGlite.defaultStartParams. */
export function startParams(setting: SyncSetting): string[] {
  const shipped = (PGlite as unknown as { defaultStartParams?: string[] }).defaultStartParams;
  const base = shipped ?? DEFAULT_START;
  if (setting === 'A') return [...base];
  const out = base.filter((part) => part !== '-F');
  if (setting === 'C' || setting === 'D' || setting === 'E')
    out.push('-c', 'wal_sync_method=fsync');
  if (setting === 'D') out.push('-c', 'synchronous_commit=off');
  return out;
}

interface EmscriptenStream {
  nfd?: number;
  path?: string;
}

/**
 * Give NODEFS a real fsync. Returns false when the module does not expose it. With `deferWal`
 * (setting E), a sync asked for a WAL file is noted, not done; a sync asked for any other file
 * first does every noted WAL sync, then its own, so the WAL is on disk before the data it covers.
 */
function hookRealSync(db: PGlite, deferWal: boolean): boolean {
  const mod = (db as unknown as { mod?: { FS?: { filesystems?: Record<string, unknown> } } }).mod;
  const nodefs = mod?.FS?.filesystems?.NODEFS as
    { stream_ops?: Record<string, unknown> } | undefined;
  if (!nodefs?.stream_ops) return false;
  const realPath = (nodefs as { realPath?: (node: unknown) => string }).realPath;
  // Noted WAL files, by their file-system node, and their real path worked out only when they are
  // synced: Postgres makes a segment as `pg_wal/xlogtemp.<pid>`, syncs it, then renames it, so a
  // path noted at the sync can be gone by the flush (that broke the first version of this hook).
  // A descriptor may be closed by then too, so each flush opens the file again.
  const pendingWal = new Set<unknown>();
  const flushWal = () => {
    for (const node of pendingWal) {
      let fd: number;
      try {
        fd = openSync(realPath!(node), 'r');
      } catch (error) {
        // Removed since (a recycled or removed segment): nothing left to sync.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          syncCounter.walGone += 1;
          continue;
        }
        throw error;
      }
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      syncCounter.walFlushed += 1;
      countSync('w');
    }
    pendingWal.clear();
  };
  nodefs.stream_ops.fsync = (stream: EmscriptenStream & { node?: unknown }) => {
    try {
      return realSync(stream);
    } catch (error) {
      syncCounter.errors.push(`${stream.path ?? '?'}: ${(error as Error).message}`);
      process.stderr.write(
        `[pglite-measure] sync hook failed on ${stream.path}: ${(error as Error).message}\n`
      );
      throw error;
    }
  };
  const realSync = (stream: EmscriptenStream & { node?: unknown }) => {
    if (typeof stream.nfd !== 'number') return 0;
    const isWal = (stream.path ?? '').includes('/pg_wal/');
    if (deferWal && isWal && realPath && stream.node) {
      pendingWal.add(stream.node);
      syncCounter.walDeferred += 1;
      return 0;
    }
    if (deferWal) flushWal();
    fsyncSync(stream.nfd);
    countSync(isWal ? 'w' : 'd');
    return 0;
  };
  return true;
}

/** What the store reports about its own durability, recorded in every run. */
export interface DurabilityReport {
  setting: SyncSetting;
  fsync: string;
  synchronousCommit: string;
  walSyncMethod: string;
  sharedBuffers: string;
  hooked: boolean;
}

/** Open (or create) the store in `folder` with one write setting. */
export async function openStore(
  folder: string,
  setting: SyncSetting
): Promise<{ db: PGlite; report: DurabilityReport }> {
  const db = await PGlite.create(folder, { startParams: startParams(setting) });
  const wantsHook = setting === 'C' || setting === 'D' || setting === 'E';
  const hooked = wantsHook ? hookRealSync(db, setting === 'E') : false;
  if (wantsHook && !hooked) throw new Error('Could not hook a real sync into PGlite NODEFS');
  const show = async (name: string) =>
    ((await db.query<Record<string, string>>(`SHOW ${name}`)).rows[0] ?? {})[name] ?? '?';
  const report: DurabilityReport = {
    setting,
    fsync: await show('fsync'),
    synchronousCommit: await show('synchronous_commit'),
    walSyncMethod: await show('wal_sync_method'),
    sharedBuffers: await show('shared_buffers'),
    hooked,
  };
  return { db, report };
}
