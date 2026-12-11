/**
 * Retention for the marketplace package cache: which entries stay, and the
 * one owner that sweeps the rest (DOR-2249).
 *
 * An entry is kept when any of these holds:
 *
 * 1. It was used in the last `IN_USE_GRACE_MS`. {@link MarketplaceCache}
 *    enforces this itself, so a request reading a tree never loses it.
 * 2. An installation records its commit (`install-metadata.json`'s
 *    `commitSha`, and `sourceKey.subpath` when the sidecar has one). Matched by
 *    commit, never by name: a direct git install keys the cache by the name a
 *    person typed, while the sidecar records the manifest's. Rebuilding an
 *    install's file record fetches this commit (DOR-2245), and after a
 *    force-push it may exist nowhere else.
 * 3. It is the most recently used entry of a package that is installed,
 *    among those rule 2 does not already keep, so a staged update is applied
 *    from the tree the check validated. Once that update is applied, the
 *    superseded tree can hold this place until the next update is staged,
 *    which still bounds the cache at two entries per package. Packages
 *    that are not installed (previewed, or since uninstalled) keep nothing, or
 *    browsing would grow the cache without bound.
 *
 * Everything else goes. The cache then holds at most two entries per
 * installed package, however often anything checks for updates.
 *
 * What installs record is read strictly ({@link listRecordedTrees}): the
 * global install roots, every registered agent's project, and every project
 * install the installer recorded (`lib/project-install-index.ts`). A sweep
 * deletes whatever that read does not return, so anything it cannot read
 * stops the sweep instead of shrinking the answer.
 *
 * Who sweeps: {@link PackageCacheRetention}. The cache grows through one
 * door, a fetch landing a new entry, so the owner sweeps right after each one
 * (coalesced), once at startup, and when a person runs `dorkos cache prune`.
 * No timer, and no disk budget: the rule already bounds the cache by what is
 * installed, so a budget could only evict what the rule protects.
 *
 * Lifetime (DOR-2484): the owner holds its one cache subscription, and
 * {@link PackageCacheRetention.stop} ends it for good. A sweep has a read
 * phase (listing what installs record) and a mutation phase (the cache's
 * removals, then the bookkeeping: the project-install records, then the
 * anchors of the installs they dropped). Stopping refuses every sweep not yet
 * in its mutation phase. A sweep already in it is told to stop removing, and
 * stop waits for what it has in flight: at most one entry's removal already
 * under way (its rename, and its delete if that had begun), or the
 * bookkeeping already begun, which runs to the end so records and anchors
 * agree. Each write is atomic, so a stall leaves the old file, never half a
 * new one. An entry renamed aside but not deleted is cleared at the next
 * start. The wait has no deadline of its own: it is bounded in work, not in
 * time, and a disk that hangs one write hangs it. On the signal path a second
 * signal exits at once; an admin restart has no such way out, which is the
 * shutdown deadline's question (DOR-2482), not this owner's.
 *
 * @module services/marketplace/cache/package-cache-retention
 */
import type { Logger } from '@dorkos/shared/logger';
import type { AgentScopeRef } from '../installed-scanner.js';
import { forgetProjectInstalls } from '../lib/project-install-index.js';
import { forgetAnchors } from '../lib/records/record-anchors.js';
import {
  subpathDigest,
  type CachedPackage,
  type MarketplaceCache,
  type RemovedEntries,
} from './marketplace-cache.js';
import {
  listRecordedTrees,
  UnreadableInstallsError,
  type RecordedTree,
} from './recorded-installs.js';

/**
 * Rules 2 and 3 of the module doc: the entries installations need. Pure, so
 * the rule is testable without a disk.
 *
 * @param entries - Every entry in the cache.
 * @param recorded - What every installation records.
 * @returns The paths of the entries to keep.
 */
export function keepRule(
  entries: readonly CachedPackage[],
  recorded: readonly RecordedTree[]
): ReadonlySet<string> {
  const kept = new Set<string>();
  const sameTree = (tree: RecordedTree, entry: CachedPackage): boolean =>
    tree.subpath === undefined || subpathDigest(tree.subpath) === entry.subpathDigest;

  // Rule 2: the recorded commit, whatever name the cache stored it under.
  for (const entry of entries) {
    if (recorded.some((tree) => tree.commitSha === entry.commitSha && sameTree(tree, entry))) {
      kept.add(entry.path);
    }
  }

  // Rule 3: the most recently used entry of each installed package, among the
  // entries rule 2 does not already keep. Otherwise reading the installed
  // commit again (DOR-2245 rebuilds a file record from it) would make it the
  // newest and cost a staged update its place.
  const newest = new Map<string, CachedPackage>();
  for (const entry of entries) {
    if (kept.has(entry.path)) continue;
    if (!recorded.some((tree) => tree.name === entry.packageName && sameTree(tree, entry))) {
      continue;
    }
    const group = `${entry.packageName}\0${entry.subpathDigest}`;
    const current = newest.get(group);
    if (!current || entry.lastUsedAt.getTime() > current.lastUsedAt.getTime()) {
      newest.set(group, entry);
    }
  }
  for (const entry of newest.values()) kept.add(entry.path);

  return kept;
}

/** A sweep was refused or abandoned because its owner has stopped (DOR-2484). */
export class RetentionStoppedError extends Error {
  /** Build the error. */
  constructor() {
    super('The package cache cleanup has stopped');
    this.name = 'RetentionStoppedError';
  }
}

/** Collaborators of {@link PackageCacheRetention}. */
export interface PackageCacheRetentionDeps {
  /** The cache to keep tidy. */
  cache: MarketplaceCache;
  /** Resolved DorkOS data directory (global installs live under it). */
  dorkHome: string;
  /**
   * Registered agents whose project installs also record trees, or
   * `undefined` when the registry is unavailable (the sweep then removes
   * nothing).
   */
  listAgentScopes: () => AgentScopeRef[] | undefined;
  /** Where background sweeps report. */
  logger: Logger;
}

/** Whether automatic cleanup is running, as `GET /api/marketplace/cache` reports it. */
export interface CleanupStatus {
  /** True while sweeps keep stopping without removing anything. */
  paused: boolean;
  /** Why, in plain words (for example "couldn't read /path"); `null` when not paused. */
  reason: string | null;
  /** ISO time the current reason first stopped a sweep; `null` when not paused. */
  since: string | null;
}

/** What one sweep removed. */
export type SweepResult = Pick<RemovedEntries, 'removed' | 'freedBytes'>;

/**
 * The package cache's retention owner. Sweeps after every new entry, once at
 * {@link start}, and on demand ({@link sweep}), applying {@link keepRule}.
 *
 * Sweeps are coalesced: one runs at a time, and every request made while it
 * runs shares the single sweep queued behind it.
 */
export class PackageCacheRetention {
  /** The sweep running now, if any. */
  private running: Promise<SweepResult> | null = null;

  /** The sweep queued behind {@link running}, shared by every request since. */
  private queued: Promise<SweepResult> | null = null;

  /** The last sweep's outcome. */
  private cleanup: CleanupStatus = { paused: false, reason: null, since: null };

  /** Ends the cache subscription {@link start} took; `null` before start or after stop. */
  private unsubscribe: (() => void) | null = null;

  /** Whether {@link start} has run; a second start does nothing. */
  private started = false;

  /** Whether {@link stop} has run; no sweep is admitted from then on. */
  private stopped = false;

  /** The mutation phase in progress, if any: what {@link stop} waits for. */
  private mutating: Promise<unknown> | null = null;

  /** Tells a mutation phase in progress to stop removing; aborted by {@link stop}. */
  private readonly stopSignal = new AbortController();

  /** What {@link stop} returned the first time, shared by every later call. */
  private stopping: Promise<void> | null = null;

  /**
   * Create the owner. Nothing runs until {@link start} or {@link sweep}.
   *
   * @param deps - Cache, data directory, agent scopes and logger.
   */
  constructor(private readonly deps: PackageCacheRetentionDeps) {}

  /**
   * Sweep after every entry the cache lands from now on, and once now. Both
   * run in the background: their removals are logged at info, a pause at
   * warn once per reason ({@link status}), and they never throw.
   *
   * Idempotent: only the first call subscribes and sweeps. After {@link stop}
   * it does nothing; a stopped owner is not restarted.
   */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.unsubscribe = this.deps.cache.onEntryWritten(() => this.sweepInBackground());
    this.sweepInBackground();
  }

  /**
   * Stop for good: end the cache subscription, refuse every later sweep with
   * {@link RetentionStoppedError} (a queued one, and a running one still in
   * its read phase, included), tell a sweep already removing entries to stop
   * after the one in flight, and wait for it. Every call shares one completion.
   *
   * @returns Resolves once nothing this owner started can still write. It
   *   never rejects: the draining sweep's own failure was already recorded.
   */
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopped = true;
    this.stopSignal.abort();
    this.unsubscribe?.();
    this.unsubscribe = null;
    const mutating = this.mutating;
    this.stopping = mutating
      ? mutating.then(
          () => undefined,
          () => undefined
        )
      : Promise.resolve();
    return this.stopping;
  }

  /**
   * Whether automatic cleanup is running, from the last sweep's outcome.
   *
   * @returns A copy of the current status.
   */
  status(): CleanupStatus {
    return { ...this.cleanup };
  }

  /**
   * Remove every entry the rule does not keep and nobody used recently.
   *
   * @returns What was removed and the bytes freed.
   * @throws When the installations cannot be listed; nothing is removed then,
   *   because a failed read must not look like "nothing is installed".
   * @throws {RetentionStoppedError} When {@link stop} has run, or runs before
   *   this sweep starts removing anything.
   */
  sweep(): Promise<SweepResult> {
    if (this.stopped) return Promise.reject(new RetentionStoppedError());
    if (this.queued) return this.queued;
    if (!this.running) return this.begin();
    const after = this.running.catch(() => undefined);
    this.queued = after.then(() => {
      this.queued = null;
      return this.begin();
    });
    return this.queued;
  }

  /**
   * Start a sweep now and track it as {@link running}.
   *
   * @internal
   */
  private begin(): Promise<SweepResult> {
    // A sweep queued before stop() must not start after it.
    if (this.stopped) return Promise.reject(new RetentionStoppedError());
    const run = this.runSweep();
    this.running = run;
    const clear = (): void => {
      if (this.running === run) this.running = null;
    };
    run.then(clear, clear);
    return run;
  }

  /**
   * One sweep: read what installations record, then let the cache remove
   * the rest.
   *
   * @internal
   */
  private async runSweep(): Promise<SweepResult> {
    try {
      const result = await this.sweepOnce();
      this.recordOutcome(null);
      return result;
    } catch (err) {
      // Stopping is not a failed sweep: the status keeps its last real outcome.
      if (!(err instanceof RetentionStoppedError)) this.recordOutcome(err);
      throw err;
    }
  }

  /**
   * Keep the last outcome, and log a pause once per change of reason rather
   * than on every sweep (a paused cache is swept after every download).
   *
   * @param err - Why the sweep stopped, or `null` when it completed.
   * @internal
   */
  private recordOutcome(err: unknown): void {
    if (err === null) {
      if (this.cleanup.paused) {
        this.deps.logger.info('[Marketplace] Automatic package cache cleanup has resumed');
      }
      this.cleanup = { paused: false, reason: null, since: null };
      return;
    }
    const reason =
      err instanceof UnreadableInstallsError
        ? err.reason
        : 'something went wrong (the server log has the details)';
    if (this.cleanup.paused && this.cleanup.reason === reason) return;
    this.cleanup = { paused: true, reason, since: new Date().toISOString() };
    this.deps.logger.warn('[Marketplace] Automatic package cache cleanup is paused', {
      reason,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  /**
   * One sweep's work.
   *
   * @internal
   */
  private async sweepOnce(): Promise<SweepResult> {
    let recorded: Awaited<ReturnType<typeof listRecordedTrees>>;
    try {
      recorded = await listRecordedTrees(this.deps.dorkHome, this.deps.listAgentScopes());
    } catch (err) {
      // A read that fails after stop is an abandoned sweep, not a paused cleanup.
      throw this.stopped ? new RetentionStoppedError() : err;
    }
    const { trees, goneProjectInstalls } = recorded;
    // The last point a sweep can be refused. This check and taking the
    // mutation phase happen in one synchronous step, so stop() either sees
    // `mutating` and waits for it, or this sees `stopped` and writes nothing.
    if (this.stopped) throw new RetentionStoppedError();
    const { signal } = this.stopSignal;
    const mutation = (async () => {
      const removal = await this.deps.cache.removeUnused(
        (entries) => keepRule(entries, trees),
        signal
      );
      // Dropping gone records can wait for the next sweep; it re-reads them.
      if (signal.aborted) return removal;
      await forgetProjectInstalls(this.deps.dorkHome, goneProjectInstalls);
      await forgetAnchors(
        this.deps.dorkHome,
        goneProjectInstalls.map((install) => install.installRoot)
      );
      return removal;
    })();
    this.mutating = mutation;
    let removal: RemovedEntries;
    try {
      removal = await mutation;
    } finally {
      if (this.mutating === mutation) this.mutating = null;
    }
    const { removed, freedBytes, failed } = removal;
    for (const { entry, error } of failed) {
      this.deps.logger.warn('[Marketplace] could not remove an unused cached package', {
        packageName: entry.packageName,
        commitSha: entry.commitSha,
        error,
      });
    }
    return { removed, freedBytes };
  }

  /**
   * {@link sweep}, with its outcome logged rather than returned.
   *
   * @internal
   */
  private sweepInBackground(): void {
    this.sweep().then(
      ({ removed, freedBytes }) => {
        if (removed.length === 0) return;
        this.deps.logger.info(
          `[Marketplace] Removed ${removed.length} unused package ${removed.length === 1 ? 'tree' : 'trees'} from the cache`,
          { freedBytes }
        );
      },
      // Already recorded and logged (once per reason) by runSweep.
      () => undefined
    );
  }
}
