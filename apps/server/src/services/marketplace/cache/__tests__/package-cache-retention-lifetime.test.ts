/**
 * @vitest-environment node
 *
 * The retention owner's lifetime (DOR-2484): one subscription, ended by
 * stop(); no sweep admitted after it; a sweep already removing entries drained.
 * Real cache and real data directory; only `removeUnused` is wrapped, to hold
 * a sweep at a known point.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { access, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '@dorkos/shared/logger';
import { readProjectInstalls, recordProjectInstall } from '../../lib/project-install-index.js';
import { MarketplaceCache } from '../marketplace-cache.js';
import { PackageCacheRetention, RetentionStoppedError } from '../package-cache-retention.js';

/** A full commit id made of one repeated hex digit. */
const sha = (digit: string): string => digit.repeat(40);

const HOUR_MS = 60 * 60 * 1000;

/** A logger whose calls a test can read. */
function spyLogger() {
  return {
    info: vi.fn<Logger['info']>(),
    warn: vi.fn<Logger['warn']>(),
    error: vi.fn<Logger['error']>(),
    debug: vi.fn<Logger['debug']>(),
  } satisfies Logger;
}

describe('PackageCacheRetention lifetime', () => {
  let dorkHome: string;
  let projectPath: string;
  let cache: MarketplaceCache;

  beforeEach(async () => {
    dorkHome = await mkdtemp(join(tmpdir(), 'cache-retention-life-'));
    projectPath = await mkdtemp(join(tmpdir(), 'cache-retention-life-project-'));
    cache = new MarketplaceCache(dorkHome);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dorkHome, { recursive: true, force: true });
    await rm(projectPath, { recursive: true, force: true });
  });

  /** Cache an entry and mark it last used an hour ago, past the in-use grace. */
  async function cached(name: string, commit: string, subpath: string) {
    const { path } = await cache.materializePackage(name, commit, subpath, async (dir) => {
      await writeFile(join(dir, 'README.md'), 'tree\n');
      return commit;
    });
    const then = new Date(Date.now() - HOUR_MS);
    await utimes(path, then, then);
    return path;
  }

  /** Read at the start of every sweep that runs, so a refused one never calls it. */
  let listAgentScopes: ReturnType<typeof vi.fn<() => { projectPath: string }[]>>;

  function retention(logger: Logger = spyLogger()) {
    listAgentScopes = vi.fn(() => [{ projectPath }]);
    return new PackageCacheRetention({ cache, dorkHome, listAgentScopes, logger });
  }

  /** A promise a test resolves by hand. */
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  /**
   * Hold every sweep after the cache's removals finish and before its
   * bookkeeping: deletion has started (and ended), bookkeeping has not.
   */
  function holdAfterRemoval() {
    const gate = deferred();
    const reached = deferred();
    const real = cache.removeUnused.bind(cache);
    const removeUnused = vi
      .spyOn(cache, 'removeUnused')
      .mockImplementation(async (keep, signal) => {
        const result = await real(keep, signal);
        reached.resolve();
        await gate.promise;
        return result;
      });
    return { removeUnused, reached: reached.promise, release: gate.resolve };
  }

  /** Whether `promise` has settled, after letting every pending callback run. */
  async function hasSettled(promise: Promise<unknown>): Promise<boolean> {
    let settled = false;
    const mark = (): void => {
      settled = true;
    };
    promise.then(mark, mark);
    await new Promise((r) => setTimeout(r, 20));
    return settled;
  }

  it('sweeps on a real cache entry before stop, and not after it', async () => {
    // Purpose: the subscription start() takes is the one stop() ends; a
    // landed entry is the positive control, then the same trigger is inert.
    const owner = retention();
    const sweep = vi.spyOn(owner, 'sweep');
    owner.start();
    expect(sweep).toHaveBeenCalledTimes(1); // the startup sweep

    await cached('before', sha('b'), '');
    expect(sweep).toHaveBeenCalledTimes(2);

    await owner.stop();
    await cached('after', sha('c'), '');
    expect(sweep).toHaveBeenCalledTimes(2);
  });

  it('subscribes and sweeps once however often start() runs', async () => {
    // Purpose: a repeated start used to add a second listener, so every
    // landed entry asked for two sweeps.
    const owner = retention();
    const sweep = vi.spyOn(owner, 'sweep');
    owner.start();
    owner.start();
    expect(sweep).toHaveBeenCalledTimes(1);

    await cached('landed', sha('b'), '');
    expect(sweep).toHaveBeenCalledTimes(2);
    await owner.stop();
  });

  it('does not start again once stopped', async () => {
    // Purpose: stop is terminal; a late start must not resubscribe.
    const owner = retention();
    const sweep = vi.spyOn(owner, 'sweep');
    await owner.stop();
    owner.start();
    await cached('landed', sha('b'), '');
    expect(sweep).not.toHaveBeenCalled();
  });

  it('refuses a manual sweep that arrives after stop, and removes nothing', async () => {
    // Purpose: `dorkos cache prune` and the capability call sweep()
    // directly; ending the subscription alone would leave them admitted.
    const path = await cached('stranger', sha('d'), '');
    const removeUnused = vi.spyOn(cache, 'removeUnused');
    const owner = retention();
    await owner.stop();

    await expect(owner.sweep()).rejects.toThrow(RetentionStoppedError);
    expect(listAgentScopes).not.toHaveBeenCalled();
    expect(removeUnused).not.toHaveBeenCalled();
    await expect(access(path)).resolves.toBeUndefined();
    expect(owner.status().paused).toBe(false);
  });

  it('abandons a running sweep still reading, before it removes anything', async () => {
    // Purpose: the read phase writes nothing, so stop need not wait for it,
    // and the sweep must not go on to remove once it has read.
    const path = await cached('stranger', sha('d'), '');
    const removeUnused = vi.spyOn(cache, 'removeUnused');
    const owner = retention();

    const running = owner.sweep();
    await owner.stop();

    await expect(running).rejects.toThrow(RetentionStoppedError);
    expect(removeUnused).not.toHaveBeenCalled();
    await expect(access(path)).resolves.toBeUndefined();
    expect(owner.status()).toEqual({ paused: false, reason: null, since: null });
  });

  it('does not mark cleanup paused when a read fails after stop', async () => {
    // Purpose: an unplugged drive failing the read mid-shutdown is an abandoned
    // sweep, not a reason to warn that cleanup has paused.
    const logger = spyLogger();
    const owner = new PackageCacheRetention({
      cache,
      dorkHome,
      listAgentScopes: () => [{ projectPath: join(projectPath, 'unplugged') }],
      logger,
    });

    const running = owner.sweep();
    await owner.stop();

    await expect(running).rejects.toThrow(RetentionStoppedError);
    expect(owner.status().paused).toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('stops a sweep already removing, waits for it, and leaves its bookkeeping to the next', async () => {
    // Purpose: stop must not hang on a long cleanup. It tells the cache to stop
    // removing, waits only for what is in flight, and skips the bookkeeping,
    // which the next sweep redoes from a fresh read.
    const removed = await cached('stranger', sha('d'), '');
    const installRoot = join(projectPath, '.dork', 'plugins', 'lint');
    await recordProjectInstall(dorkHome, { projectPath, installRoot, name: 'lint' });
    const { removeUnused, reached, release } = holdAfterRemoval();
    const owner = retention();

    const running = owner.sweep();
    await reached;
    await expect(access(removed)).rejects.toThrow(); // removed before stop
    const stopping = owner.stop();

    expect(removeUnused.mock.calls[0]?.[1]?.aborted).toBe(true);
    expect(await hasSettled(stopping)).toBe(false);

    release();
    await stopping;
    await expect(running).resolves.toMatchObject({ removed: [{ path: removed }] });
    expect(await readProjectInstalls(dorkHome)).toHaveLength(1);

    // Positive control: a later owner's sweep drops the record.
    removeUnused.mockRestore();
    await retention().sweep();
    expect(await readProjectInstalls(dorkHome)).toEqual([]);
  });

  it('has the cache stop removing after the entry in flight once told to', async () => {
    // Purpose: what bounds stop's wait. The entry renamed aside when the stop
    // lands is left for the next start instead of measured and deleted, and no
    // other entry is touched.
    const paths = [
      await cached('one', sha('a'), ''),
      await cached('two', sha('b'), ''),
      await cached('three', sha('c'), ''),
    ];
    // Aborted from the moment the first entry leaves its place: right after
    // that entry's rename, whichever entry the listing puts first.
    const signal = {
      get aborted() {
        return paths.some((path) => !existsSync(path));
      },
    } as AbortSignal;

    const result = await cache.removeUnused(() => new Set(), signal);

    expect(result.removed).toHaveLength(1);
    expect(result.freedBytes).toBe(0);
    expect(paths.filter((path) => existsSync(path))).toHaveLength(2);
    const trees = join(cache.cacheRoot, 'trees');
    expect((await readdir(trees)).filter((name) => name.startsWith('.tmp-prune-'))).toHaveLength(1);

    await cache.removeLeftovers();
    expect((await readdir(trees)).filter((name) => name.startsWith('.tmp-prune-'))).toEqual([]);
  });

  it('never starts the sweep queued behind a running one', async () => {
    // Purpose: a queued sweep was admitted before stop but has not begun;
    // it must be refused, not run after shutdown.
    const { removeUnused, reached, release } = holdAfterRemoval();
    const owner = retention();

    const running = owner.sweep();
    await reached;
    const queued = owner.sweep();
    const stopping = owner.stop();

    release();
    await stopping;
    await expect(running).resolves.toBeDefined();
    await expect(queued).rejects.toThrow(RetentionStoppedError);
    expect(listAgentScopes).toHaveBeenCalledTimes(1); // the queued sweep never began
    expect(removeUnused).toHaveBeenCalledTimes(1);
  });

  it('refuses a manual sweep at once while a stopped owner is still draining', async () => {
    // Purpose: a late request must not queue behind the drain and wait for it.
    const { reached, release } = holdAfterRemoval();
    const owner = retention();
    const running = owner.sweep();
    await reached;
    const stopping = owner.stop();

    const late = owner.sweep();
    expect(await hasSettled(late)).toBe(true);
    await expect(late).rejects.toThrow(RetentionStoppedError);

    release();
    await stopping;
    await running;
  });

  it('shares one completion between every stop call', async () => {
    // Purpose: shutdown and a reset may both stop the owner; the second
    // caller must wait for the same drain, not return early.
    const { reached, release } = holdAfterRemoval();
    const owner = retention();
    void owner.sweep();
    await reached;

    const first = owner.stop();
    const second = owner.stop();
    expect(second).toBe(first);
    expect(await hasSettled(second)).toBe(false);

    release();
    await expect(second).resolves.toBeUndefined();
  });

  it('resolves stop even when the draining sweep fails', async () => {
    // Purpose: a failed removal is the sweep's outcome, already recorded;
    // it must not fail the shutdown that waited for it.
    const gate = deferred();
    const reached = deferred();
    vi.spyOn(cache, 'removeUnused').mockImplementation(async () => {
      reached.resolve();
      await gate.promise;
      throw new Error('disk went away');
    });
    const owner = retention();
    const running = owner.sweep();
    await reached.promise;
    const stopping = owner.stop();

    gate.resolve();
    await expect(running).rejects.toThrow(/disk went away/);
    await expect(stopping).resolves.toBeUndefined();
  });
});
