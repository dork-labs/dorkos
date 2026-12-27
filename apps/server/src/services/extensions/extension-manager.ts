/**
 * Orchestrates the extension lifecycle by combining discovery, compilation,
 * server lifecycle, and enable/disable persistence via ConfigManager.
 *
 * Acts as the facade for the extension system — routes, middleware, and other
 * services interact with extensions exclusively through this class. Internal
 * work is delegated to focused collaborators:
 *
 * - {@link ExtensionDiscovery} — filesystem scanning + manifest parsing
 * - {@link ExtensionCompiler} — esbuild compilation (client + server)
 * - {@link ExtensionServerLifecycle} — server-side init/shutdown/routing
 * - {@link scaffoldExtension} — new extension scaffolding
 * - {@link testClientExtension} / {@link testServerCompilation} — headless testing
 *
 * @module services/extensions/extension-manager
 */
import { extensionErrors, withSupervisedStatus } from './isolation/recovery/diagnostics.js';
import type { ExtensionHttpHandler } from './http/extension-http.js';
import type { ExtensionRecord, ExtensionRecordPublic } from '@dorkos/extension-api';
import { isEnabled, setEnabled, type CoreExtensionInfo } from './extension-enable-resolution.js';
import { ExtensionDiscovery } from './extension-discovery.js';
import { ExtensionCompiler } from './extension-compiler.js';
import { applyCompileResult, compileEnabledRecords } from './copies/extension-compile-result.js';
import {
  ExtensionServerLifecycle,
  type ServerLifecycleOptions,
} from './extension-server-lifecycle.js';
import { extensionCopyState, runningCopyChanged } from './copies/extension-copy-state.js';
import { extensionFolderExists } from './copies/extension-copy-presence.js';
import { ExtensionFileWatcher } from './copies/extension-file-watcher.js';
import { testClientExtension, testServerCompilation } from './extension-test-harness.js';
import { scaffoldExtension, buildCreateResult } from './extension-scaffolder.js';
import { approveNewScaffold, pinScaffoldClient } from './pin/extension-scaffold-approval.js';
import { configManager } from '../core/config-manager.js';
import { logConfigWrite } from '../core/operator/config-write.js';
import type { ExtensionTemplate } from './extension-templates.js';
import {
  toPublic,
  type CreateExtensionResult,
  type ReloadExtensionResult,
  type TestExtensionResult,
  type ToggleExtensionResult,
} from './extension-manager-types.js';
import {
  approvedSourceOf,
  isSameStoredCopy,
  isApprovedCopy,
  isScreenHalfWithheld,
  mayLoadClientHalf,
  mayRunExtensionCode,
  type ExtensionApprovals,
} from './extension-load-policy.js';
import type { CapabilityRegistry } from '../core/capabilities/registry.js';

import { logger } from '../../lib/logger.js';
import {
  collectUnusedSnapshots,
  placeSnapshots,
  recheckAtItsLevel,
  runFromSnapshot,
} from './pin/extension-snapshot-placement.js';
import {
  ApprovalRefusedError,
  approvalFor,
  liveDigestOf,
  whyUnpinnable,
} from './pin/extension-content-pin.js';
import {
  trustSourceWrite,
  untrustSourceApprovals,
  settleLegacyApprovals,
  upkeepApprovals,
} from './pin/extension-approval-upkeep.js';
import {
  dropGoneExtensions,
  forgetDroppedLater,
  forgetToolSettings,
} from './pin/stale-approvals.js';
import type { ForgetToolPermissions } from './pin/stale-approvals.js';
import {
  deliverSkillChange,
  reconcileRunningSkills,
  mergeSkillChanges,
  type RunningSkillsChange,
} from './agent-skills/running-skills-ledger.js';
import { declaredSet, isSamePermissionSet } from './isolation/permission-coverage.js';
import { isExpectedCopy, type ExpectedCopy } from './pin/extension-expected-copy.js';
import { bundleDigestOf, isPathTrustApproval } from './pin/extension-path-trust.js';
import { withoutExtension, withoutPersonChoices } from './rooms/extension-room-access.js';
import { withRunApproval } from './pin/extension-approval-write.js';
import { approvalHeirOf, isRealPathWithin, keptForAnotherCopy } from './pin/approval-heir.js';
import { isSameCwd } from './boot/same-cwd.js';
import { followDebounced } from './boot/debounced-follow.js';
import { withDismissal } from './copies/copy-dismissal.js';
import { startBootServers } from './boot/extension-boot-servers.js';
import * as firstStarts from './boot/extension-readiness.js';

/**
 * How long discovery waits for a burst of project changes to settle before it
 * re-scans (spec `flow-multiproject` §9.2).
 */
const PROJECT_RESCAN_DEBOUNCE_MS = 2_000;

/**
 * Why {@link ExtensionManager.dismissApproval} refused, when it did.
 *
 * - `not_found` — no extension has that id.
 * - `core` — it ships with DorkOS, so there is nothing to decline.
 * - `stale` — the copy on disk is no longer the one the person was shown.
 */
export type DismissApprovalRefusal = 'not_found' | 'core' | 'stale';

export type { CreateExtensionResult, ReloadExtensionResult, TestExtensionResult };

/**
 * What {@link ExtensionManager.attachSkillDelivery} does with a change to the
 * running extensions' skills (DOR-2685).
 */
export interface ExtensionSkillDelivery {
  /**
   * Project one project again: its local extension skills changed. `remaining`
   * is false when no extension's skills are left there, so a caller can skip a
   * project that has nothing to add and no harness set up.
   */
  projectChanged(project: { root: string; ids: string[]; remaining: boolean }): unknown;
  /** The global extension skills changed: refresh the plugins sessions load. */
  globalChanged(): unknown;
}

/**
 * Facade for the extension system.
 */
export class ExtensionManager {
  private discovery: ExtensionDiscovery;
  private compiler: ExtensionCompiler;
  private serverLifecycle: ExtensionServerLifecycle;
  private extensions: Map<string, ExtensionRecord> = new Map();
  private currentCwd: string | null = null;
  /**
   * Tier metadata for bundled core extensions, keyed by id (from
   * {@link ensureCoreExtensions} at startup). Drives origin tagging and
   * tier-aware enable resolution during {@link reload} (phase 3).
   */
  private coreExtensions: Map<string, CoreExtensionInfo>;
  /**
   * Who hears that the set of extensions waiting for a person may have changed
   * (DOR-2517). The Activity inbox's live source subscribes; see
   * `extension-approval-queue.ts`.
   */
  private changeListeners = new Set<() => void>();
  /**
   * Copies a newer copy of the same trusted origin shadows (spec
   * `flow-multiproject` §9.2). Listed by `GET /api/extensions` with
   * `shadowedBy`, and nowhere else: they never compile or run.
   */
  private shadowed: ExtensionRecord[] = [];
  /** The tail of the scan queue: scans run one at a time, in order. */
  private scans: Promise<void> = Promise.resolve();
  /**
   * The known project roots discovery scans besides the working directory, or
   * null before the composition root wires the project registry in.
   */
  private projectRoots: ((cwd: string | null) => Promise<readonly string[]>) | null = null;
  /** Tells connected clients which extensions changed under them. */
  private announceReloaded: ((ids: string[]) => void) | null = null;
  /** Delivers running extensions' skills; see {@link attachSkillDelivery}. */
  private skillDelivery: ExtensionSkillDelivery | null = null;
  /** The tail of the skills reconcile queue: one at a time, in order. */
  private skillsReconcile: Promise<void> = Promise.resolve();
  /** What changed while nothing was attached to deliver it (boot). */
  private undeliveredSkills: RunningSkillsChange | null = null;
  /** Clears an uninstalled extension's tool permission settings; see {@link attachAgentTools}. */
  private forgetToolPermissions: ForgetToolPermissions | null = null;
  private fileWatcher: ExtensionFileWatcher | null = null;
  /** Set by {@link stop}: scans halt at their next step, and nothing more is queued. */
  private stopping = false;
  /** Ids a scan dropped before the permission writer was wired (`forgetDroppedLater`). */
  private unforgotten: string[] = [];

  /**
   * Build the extension system rooted at one DorkOS data directory.
   *
   * @param dorkHome - DorkOS's data directory, which every extension root is
   *   read relative to.
   * @param coreExtensions - Tier metadata for the bundled core extensions.
   * @param options - Server lifecycle options (`ServerLifecycleOptions` in
   *   `extension-server-lifecycle.ts`): how long a server `register()` may
   *   take, DorkOS's own port, and the restart and watchdog timings of
   *   isolated extensions. Tests shorten them.
   */
  constructor(
    readonly dorkHome: string,
    coreExtensions: CoreExtensionInfo[] = [],
    options: Omit<ServerLifecycleOptions, 'recordOf' | 'onStatusChange'> = {}
  ) {
    this.coreExtensions = new Map(coreExtensions.map((info) => [info.id, info]));
    this.discovery = new ExtensionDiscovery(dorkHome);
    this.compiler = new ExtensionCompiler(dorkHome);
    this.serverLifecycle = new ExtensionServerLifecycle(dorkHome, this.compiler, {
      ...options,
      recordOf: (id) => this.extensions.get(id),
      // An isolated extension stopped, restarted or gave up on its own:
      // clients re-read its card, and anything listening hears it.
      onStatusChange: (id) => {
        this.announceReloaded?.([id]);
        this.emitChanged();
      },
    });
  }

  /**
   * Expose the internal {@link ExtensionCompiler} so the marketplace install
   * pipeline can share the same instance (and therefore the same esbuild
   * cache) as the extension system rather than constructing a parallel one.
   */
  getCompiler(): ExtensionCompiler {
    return this.compiler;
  }

  /**
   * The public record for a copy that runs (or would run): the record, where each declared tool
   * stands (DOR-2685) and the apps it calls. Shadowed copies go through `toPublic` without both.
   */
  private publicOf(record: ExtensionRecord, approvals: ExtensionApprovals): ExtensionRecordPublic {
    const shown = withSupervisedStatus(record, this.serverLifecycle.supervisedStatus(record.id));
    return toPublic(shown, approvals, this.serverLifecycle.toolStatuses(record), this.extensions);
  }

  /**
   * Connect running extensions' tools to the rest of DorkOS, once boot has
   * composed the capability registry (DOR-2685). Extensions start before it
   * exists, so tools of every instance already running are handed over here.
   *
   * @param wiring.registry - The live capability registry.
   * @param wiring.forgetToolPermissions - Clears every permission setting
   *   (defaults and each agent's own) kept for one extension's tools. Called
   *   when an extension is uninstalled, so a standing Allowed never carries
   *   over to whatever is installed under the same id next.
   */
  attachAgentTools(wiring: {
    registry: CapabilityRegistry;
    forgetToolPermissions?: ForgetToolPermissions;
  }): void {
    if (firstStarts.startFailed(this)) return; // No extension system: as when none started.
    this.forgetToolPermissions = wiring.forgetToolPermissions ?? null;
    void forgetDroppedLater(this.forgetToolPermissions, this.unforgotten);
    this.serverLifecycle.attachCapabilityRegistry(wiring.registry);
  }

  /**
   * Connect running extensions' skills to the rest of DorkOS (DOR-2685).
   *
   * Every change to which extensions run — a scan, turning one on or off, an
   * approval or its withdrawal, an uninstall, a reload — republishes the
   * running-skills ledger (`running-skills-ledger.ts`) and hands what changed
   * to `delivery`: each project whose local extension skills changed is
   * projected again, and a change to the global ones refreshes the plugins
   * Claude Code sessions load. Changes made before this is attached (the boot
   * scan) are delivered as soon as it is.
   *
   * @param delivery - What to do with a change. Its failures are logged and
   *   never reach the change that caused them.
   */
  attachSkillDelivery(delivery: ExtensionSkillDelivery): void {
    if (firstStarts.startFailed(this)) return; // No extension system: as when none started.
    this.skillDelivery = delivery;
    const pending = this.undeliveredSkills;
    this.undeliveredSkills = null;
    if (pending) deliverSkillChange(delivery, pending);
  }

  /** Resolves once every skills reconcile asked for so far has finished. */
  whenSkillsSettled(): Promise<void> {
    return this.skillsReconcile;
  }

  /**
   * Republish the running-skills ledger after the change that just happened,
   * one reconcile at a time and off the caller's path. Best-effort: a failure
   * is logged, and the next change tries again from the disk as it is.
   */
  private scheduleSkillsReconcile(): void {
    this.skillsReconcile = this.skillsReconcile
      .then(async () => {
        const change = await reconcileRunningSkills(this.listRecords(), {
          dorkHome: this.dorkHome,
          config: configManager.get('extensions'),
          core: this.coreExtensions,
        });
        if (change.projects.length === 0 && !change.globalChanged) return;
        const delivery = firstStarts.startFailed(this) ? null : this.skillDelivery;
        if (delivery) deliverSkillChange(delivery, change);
        else this.undeliveredSkills = mergeSkillChanges(this.undeliveredSkills, change);
      })
      .catch((err) => {
        logger.warn('[Extensions] Could not publish the running extensions\u2019 skills', err);
      });
  }

  /**
   * Initialize the extension system: clean stale cache, discover, compile, and
   * start servers (`startBootServers`). Boot runs it behind the open port. The
   * scan is one queued job, claimed at the call, so an enable or approval asked
   * for meanwhile waits behind it. The server-half pass after it runs outside
   * the queue, as it always did: a turn-off lands mid-start and wins (DOR-2685),
   * and a re-scan asked for meanwhile ({@link requestRefresh}) waits for the
   * whole first start.
   *
   * A throw leaves the manager holding no extension and running none, and every
   * later queued job is refused: as it was when a failed start left no manager.
   *
   * @param cwd - Current working directory (null if none active)
   * @returns Settles with the first start; {@link whenReady} returns it too.
   */
  initialize(cwd: string | null): Promise<void> {
    this.currentCwd = cwd;
    return firstStarts.beginFirstStart(this, (start) => this.startUp(start));
  }

  /** The first start itself; see {@link initialize}. */
  private async startUp(start: firstStarts.FirstStart): Promise<void> {
    try {
      // The scan is queued, claimed at the call. The server-half pass below is
      // not, as before: a turn-off queued meanwhile lands mid-start and wins,
      // and an app's `register()` may queue work without waiting behind itself.
      await this.enqueue(async () => {
        await this.compiler.cleanStaleCache();
        // Nothing runs yet, so there is nothing to switch: scan, then start below.
        // Each step halts first once DorkOS is stopping: no write, no spawn.
        firstStarts.haltIf(this.stopping);
        await this.rescan();
        firstStarts.haltIf(this.stopping);
        // Older approvals had this first scan to find their copy, and only it.
        settleLegacyApprovals();
      });
      await startBootServers(
        this.extensions.values(),
        (record) => this.needsServer(record),
        (record) => this.serverLifecycle.initialize(record.id, record),
        () => firstStarts.haltIf(this.stopping)
      );
      firstStarts.haltIf(this.stopping);
      await this.tidySnapshots();
      start.state = 'ready';
    } catch (err) {
      start.state = 'failed';
      for (const id of this.extensions.keys()) {
        await this.serverLifecycle.shutdown(id).catch(() => undefined);
      }
      this.extensions.clear();
      this.shadowed = [];
      throw err;
    }
  }

  /**
   * Settles with the first start ({@link initialize}): resolves once it is
   * done, rejects when it failed; resolved before one was ever asked for.
   * Callers that cannot wait long use `waitForExtensions` (`boot/extension-readiness.ts`).
   */
  whenReady(): Promise<void> {
    return firstStarts.firstStartOf(this).done;
  }

  /**
   * Stop for shutdown: a scan under way halts at its next step, and no new one
   * runs. Waits, bounded, for the step under way, so shutdown never goes on
   * while one is mid-write.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.stopFileWatcher();
    await firstStarts.settleWithin([this.whenIdle(), this.whenReady()], firstStarts.STOP_WAIT_MS);
  }

  /**
   * Re-scan every root, recompile, and move every id whose running copy
   * changed onto its new copy (see {@link switchCopies}). Every re-scan goes
   * through here — `POST /api/extensions/rescans`, `reload_extensions`, a
   * working-directory change, a new project, an install — so a copy that was
   * replaced never keeps its old server code running.
   *
   * @returns The public records after the scan.
   */
  async reload(): Promise<ExtensionRecordPublic[]> {
    // Never beside the first start's server-half pass (bounded; not from inside it).
    await firstStarts.beforeReload(this);
    await this.enqueue(() => this.switchCopies());
    return this.listPublic();
  }

  /**
   * Ask for a {@link reload} without waiting for it: the scan reads every
   * known project, so a request handler answers first and clients learn what
   * changed from the `extension_reloaded` broadcast. Scans run one at a time.
   */
  requestRefresh(options: { establishBaseline?: boolean } = {}): void {
    // Asked during the first start, it runs once that start's server-half pass is done.
    void firstStarts
      .afterFirstStart(this, () => this.enqueue(() => this.switchCopies(options)))
      .catch((err) => {
        logger.warn('[Extensions] A background re-scan failed', err);
      });
  }

  /** Follow installed source folders once the ordinary startup scans have settled. */
  async startFileWatcher(): Promise<void> {
    await firstStarts.afterFirstStart(this, () => this.whenIdle());
    if (this.fileWatcher || this.stopping || firstStarts.startFailed(this)) return;
    this.fileWatcher = new ExtensionFileWatcher({
      source: this,
      presenceChanged: () => this.emitChanged(),
    });
    await this.fileWatcher.start();
  }

  /** Release source-folder watches before shutting the server down. */
  async stopFileWatcher(): Promise<void> {
    await this.fileWatcher?.stop();
    this.fileWatcher = null;
  }

  /** Resolves once every scan asked for so far has finished. */
  whenIdle(): Promise<void> {
    return this.scans.then(
      () => undefined,
      () => undefined
    );
  }

  /**
   * Run `job` after every scan queued before it, one at a time.
   *
   * A scan reads the config once and then replaces every record, so turning
   * an extension on or off, approving or withdrawing it, starting or reloading
   * its server half all run here too. Run beside a scan, the change landed on
   * a record the scan then threw away (DOR-4886). A job must never wait on
   * another queued job: it would wait behind itself.
   */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    // After a failed first start nothing more runs: no manager ran anything then.
    // Nor once DorkOS is stopping.
    const run = () => {
      if (firstStarts.startFailed(this)) return Promise.reject(new Error('Not started.'));
      return this.stopping ? Promise.reject(new firstStarts.ExtensionsStoppingError()) : job();
    };
    const next = this.scans.then(run, run);
    this.scans = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  /** The scan itself: discover, record, bind old approvals, compile. */
  private async rescan(options: { establishBaseline?: boolean } = {}): Promise<void> {
    const config = configManager.get('extensions');
    const projects = await this.readProjectRoots();
    const discover = (
      options.establishBaseline === false ? this.discovery.recheck : this.discovery.discover
    ).bind(this.discovery);
    const discovered = await discover(this.currentCwd, config, this.coreExtensions, projects);
    firstStarts.haltIf(this.stopping); // Before any record, config or snapshot changes.
    const records = discovered.filter((rec) => !rec.shadowedBy);
    this.shadowed = discovered.filter((rec) => !!rec.shadowedBy);

    this.extensions.clear();
    for (const rec of records) {
      this.extensions.set(rec.id, rec);
    }
    upkeepApprovals(records, this.shadowed, this.dorkHome);
    // Gone, not replaced (DOR-4305): its approval and Allowed tool settings go.
    await dropGoneExtensions(records, this.shadowed, this.forgetToolPermissions, this.unforgotten);
    await placeSnapshots(this.dorkHome, records, configManager.get('extensions'));

    // One extension's unexpected compile throw never stops the rest.
    await compileEnabledRecords(this.extensions.values(), this.compiler);
    this.emitChanged();
  }

  /**
   * Scan every known project too, and re-scan when the set of projects
   * changes (spec `flow-multiproject` §9.2). Called once by the composition
   * root, before {@link initialize}.
   *
   * The re-scan is debounced (a burst of new folders is one pass) and runs off
   * the request path. When the copy that runs for an id changes — a newer copy
   * of the same trusted origin appeared in another project, or the newest one
   * was deleted — its server half is restarted on the new copy and clients are
   * told, with nothing for anyone to click.
   *
   * @param source.roots - The known project roots to scan, given the working
   *   directory. Only roots core has seen itself; never ones only an extension
   *   reported (§6.1).
   * @param source.onChange - Subscribe to changes in that set.
   * @param options.debounceMs - How long to wait for a burst to settle.
   * @param options.announce - Tell connected clients which ids changed.
   * @returns Stops following project changes.
   */
  followProjects(
    source: {
      roots: (cwd: string | null) => Promise<readonly string[]>;
      onChange: (listener: () => void) => () => void;
    },
    options: { debounceMs?: number; announce?: (ids: string[]) => void } = {}
  ): () => void {
    this.projectRoots = source.roots;
    if (options.announce) this.announceReloaded = options.announce;
    const debounceMs = options.debounceMs ?? PROJECT_RESCAN_DEBOUNCE_MS;
    return followDebounced(source.onChange, debounceMs, () => this.requestRefresh());
  }

  /** The known project roots, or none when the registry is not wired or fails. */
  private async readProjectRoots(): Promise<readonly string[]> {
    if (!this.projectRoots) return [];
    try {
      return await this.projectRoots(this.currentCwd);
    } catch (err) {
      logger.warn('[Extensions] Could not read the known projects; scanning only this folder', err);
      return [];
    }
  }

  /**
   * Re-scan, then move every id whose running copy changed onto its new copy:
   * restart its server half there, and tell connected clients. An id that may
   * now run for the first time (its source was just trusted) starts too, and
   * one that may no longer run stops.
   *
   * @returns The ids whose copy, or whose right to run, changed.
   */
  private async switchCopies(options: { establishBaseline?: boolean } = {}): Promise<string[]> {
    const before = new Map(
      [...this.extensions.values()].map((rec) => [
        rec.id,
        extensionCopyState(rec, configManager.get('extensions')),
      ])
    );
    await this.rescan(options);
    const approvals = configManager.get('extensions');
    const changed: string[] = [];
    for (const rec of this.extensions.values()) {
      const prior = before.get(rec.id);
      const current = extensionCopyState(rec, approvals);
      if (!runningCopyChanged(prior, current)) {
        if (prior?.shown !== current.shown) changed.push(rec.id);
        continue;
      }
      changed.push(rec.id);
      if (prior) await this.serverLifecycle.shutdown(rec.id);
      if (current.runs && this.needsServer(rec)) {
        const result = await this.serverLifecycle.initialize(rec.id, rec);
        if (!result.ok) {
          logger.warn(
            `[Extensions] Server init on the new copy of ${rec.id} failed: ${result.error}`
          );
        }
      }
    }
    for (const id of before.keys()) {
      if (!this.extensions.has(id)) {
        changed.push(id);
        await this.serverLifecycle.shutdown(id);
      }
    }
    // Only now, with every server half on its current copy, can a snapshot the
    // old copies ran from go.
    await this.tidySnapshots();
    if (changed.length > 0) this.announceReloaded?.(changed);
    return changed;
  }

  /**
   * Hear about every change that can move an extension into or out of the set
   * waiting for a person: a re-scan, a working-directory change, enabling or
   * disabling, approving, withdrawing an approval, or a "Not now" (DOR-2517).
   *
   * Says only that something MAY have changed. The listener reads the records
   * and diffs them itself, so a missed or doubled call cannot leave it wrong.
   *
   * @param listener - Called after each such change. Must not throw; a throw is
   *   logged and swallowed so it cannot fail the change that produced it.
   * @returns A function that removes the listener.
   */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  /** Every discovered extension record, in discovery order. */
  listRecords(): ExtensionRecord[] {
    return Array.from(this.extensions.values());
  }

  /** Tell every {@link onChange} listener, isolating each one's failure. */
  private emitChanged(): void {
    // Every change that can move an extension into or out of the running set
    // passes through here, so this is where its skills are republished.
    this.scheduleSkillsReconcile();
    for (const listener of this.changeListeners) {
      try {
        listener();
      } catch (err) {
        logger.warn('[Extensions] A change listener threw', err);
      }
    }
  }

  /**
   * Reload a single extension: recompile and update its record.
   *
   * Refuses an extension the user has turned OFF. Without that check this method
   * silently turned a disabled extension back on: {@link applyCompileResult} writes
   * `status = 'compiled'` over whatever the status was, and `'compiled'` is one of
   * the statuses {@link ExtensionServerLifecycle.initialize} accepts — so
   * `reload_extensions --id <a-disabled-extension>` mounted its routes and ran its
   * `server.ts`, with the app still showing the toggle as off.
   *
   * The question is asked of {@link isEnabled} against stored config, NOT of
   * `record.status`, precisely because the status field is what the bug corrupts.
   * Config is the user's decision; status is a derived cache of it.
   *
   * A compile error does not trip this. `compile_error` leaves config untouched, so
   * `isEnabled` still says yes and the next reload after a fix goes straight
   * through — the edit-fix-reload loop keeps working.
   */
  reloadExtension(id: string): Promise<ReloadExtensionResult> {
    return this.enqueue(() => this.reloadExtensionNow(id));
  }

  /** {@link reloadExtension}'s body, run on the scan queue. */
  private async reloadExtensionNow(id: string): Promise<ReloadExtensionResult> {
    const record = this.extensions.get(id);
    if (!record) throw new Error(`Extension '${id}' not found`);

    if (!isEnabled(id, configManager.get('extensions'), this.coreExtensions)) {
      throw new Error(
        `Extension '${id}' is turned off, so DorkOS did not reload it. Nothing about it ran. ` +
          `Turn it on in Settings > Extensions in DorkOS first, then reload.`
      );
    }
    await this.recheckPin(record);

    const compileResult = await this.compiler.compile(record);
    const ok = applyCompileResult(record, compileResult);

    if (!ok && 'error' in compileResult) {
      return {
        id,
        status: 'compile_error',
        bundleReady: false,
        sourceHash: compileResult.sourceHash,
        error: {
          code: compileResult.error.code,
          message: compileResult.error.message,
          errors: compileResult.error.errors,
        },
      };
    }

    if (record.hasServerEntry || record.hasDataProxy) {
      await this.serverLifecycle.shutdown(id);
      // A reload (a dev link's save included) is a fresh start for an
      // isolated extension: its crash count goes (DOR-2686).
      this.serverLifecycle.resetRestarts(id);
      const serverResult = await this.serverLifecycle.initialize(id, record);
      if (!serverResult.ok) {
        logger.warn(`[Extensions] Server reload failed for ${id}: ${serverResult.error}`);
      }
    }
    // A declared skill whose `SKILL.md` just appeared (a dev link's save) joins
    // the ledger now rather than at the next scan.
    this.scheduleSkillsReconcile();
    // New screen code on a path-trusted copy waits for a person (DOR-3068):
    // its server half reloaded above, and its card is raised now.
    const withheld = isScreenHalfWithheld(record, configManager.get('extensions'));
    if (withheld) this.emitChanged();

    return { id, status: 'compiled', bundleReady: !withheld, sourceHash: record.sourceHash };
  }

  /** Compile and activate an extension headlessly to verify it loads. */
  async testExtension(id: string): Promise<TestExtensionResult> {
    const record = this.extensions.get(id);
    if (!record) throw new Error(`Extension '${id}' not found`);
    await this.recheckPin(record);
    return testClientExtension(record, this.compiler);
  }

  /** Test server-side compilation without loading. */
  async testServerCompilation(id: string): Promise<string | null> {
    const record = this.extensions.get(id);
    if (!record) return null;
    return testServerCompilation(record, this.compiler);
  }

  /**
   * Scaffold a new extension directory with manifest and starter code, then
   * compile and enable it.
   *
   * The door is `create_extension`, which our own agents call. On a Trusted
   * install (ADR 261006-225605, item 5) the new copy is approved to run as it is
   * created: see {@link approveNewScaffold}. Callers must not reach this for
   * code that came from anywhere else.
   *
   * @param options - What to create, and where.
   * @param options.approveIfTrusted - Whether the caller is one of our agents,
   *   whose new extension a Trusted install approves at once. A caller that
   *   cannot be told from an outsider leaves it off, and the copy waits.
   * @param options.agentHome - The creating agent's own folder. The extension
   *   is created there, at `.dork/extensions/<name>` (DOR-3068), and an id
   *   DorkOS already knows anywhere is refused.
   * @param options.recordAuthor - Whether the approval records that folder as
   *   the author's (`authorHome`), so its server edits keep path trust. Off for
   *   a turn that read a stranger's words or ran under a ceiling.
   */
  async createExtension(options: {
    name: string;
    description?: string;
    template: ExtensionTemplate;
    scope: 'global' | 'local';
    approveIfTrusted?: boolean;
    agentHome?: string;
    recordAuthor?: boolean;
  }): Promise<CreateExtensionResult> {
    const { approveIfTrusted, agentHome, recordAuthor, ...rest } = options;
    // Throws when the name is spoken for in any root, or for an agent's create
    // anywhere DorkOS knows it (the squat refusal), so nothing below ever
    // approves a folder this call did not just create.
    const scaffoldResult = await scaffoldExtension({
      ...rest,
      dorkHome: this.dorkHome,
      currentCwd: this.currentCwd,
      agentHome,
      knownIds: [...this.extensions.keys(), ...this.shadowed.map((r) => r.id)],
    });
    const author = recordAuthor ? agentHome : undefined;
    const autoApproved =
      approveIfTrusted === true &&
      (await approveNewScaffold(this.dorkHome, rest.name, scaffoldResult, author));

    await this.reload();
    await this.enable(rest.name);

    const record = this.extensions.get(rest.name);
    // Path trust is for its server half; its screen half is pinned to the
    // bundle just built from the scaffold (DOR-3068).
    if (autoApproved && record) pinScaffoldClient(record, scaffoldResult.digest);
    return {
      // The scope it was really created in (an agent's own folder is local).
      ...buildCreateResult(scaffoldResult, rest, record),
      ...(autoApproved && { autoApproved }),
    };
  }

  /** Get all extensions as public records (for API responses). */
  listPublic(): ExtensionRecordPublic[] {
    const approvals = configManager.get('extensions');
    return Array.from(this.extensions.values()).map((record) => this.publicOf(record, approvals));
  }

  /** Broken clients and stopped servers, with their latest reason even during backoff. */
  listErrors(): ExtensionRecordPublic[] {
    return extensionErrors(this.listPublic(), (id) => this.serverLifecycle.supervisedStatus(id));
  }

  /**
   * The copies a newer copy of the same trusted origin shadows, as public
   * records with `shadowedBy` set (spec `flow-multiproject` §9.2). Only
   * `GET /api/extensions` lists them, after the copies that run.
   */
  listShadowedPublic(): ExtensionRecordPublic[] {
    const approvals = configManager.get('extensions');
    return this.shadowed.map((record) => toPublic(record, approvals));
  }

  /**
   * Trust every extension that provably comes from `source` (spec
   * `flow-multiproject` §9.3): copies whose trusted origin names it run from
   * now on without asking. Only the person-bar route may call this.
   *
   * @param source - A normalized `owner/repo`.
   * @returns `added` when it was not trusted before, `already` otherwise, or
   *   `unproven` when no copy DorkOS can see provably comes from it: trust is
   *   granted once per PROVEN source (invariant 15).
   */
  async trustSource(source: string): Promise<'added' | 'already' | 'unproven'> {
    const known = [...this.extensions.values(), ...this.shadowed].some(
      (rec) => rec.trustedOrigin?.source === source
    );
    const written = trustSourceWrite(source, known);
    if (written !== 'added') return written;
    // Copies from it may run now; the scan that starts them runs after this
    // answer, and clients hear from the `extension_reloaded` broadcast.
    this.emitChanged();
    this.requestRefresh();
    return 'added';
  }

  /**
   * Stop trusting `source` (spec `flow-multiproject` §9.3). Extensions from it
   * that are turned ON stay on, exactly as they are: each copy that runs today
   * only because of this source is given its own approval, pinned to that copy
   * (its folder and plugin, never the origin) and, for a project copy, to its
   * files' digest, so it keeps running from its verified snapshot and any
   * change asks again. Nothing the person is using stops. Everything else from the source — a turned-off extension, a newer
   * copy, a new extension — asks again. Only the person-bar route may call this.
   *
   * @param source - A normalized `owner/repo`.
   * @returns Whether the source was trusted.
   */
  async untrustSource(source: string): Promise<boolean> {
    const on = (id: string) => isEnabled(id, configManager.get('extensions'), this.coreExtensions);
    if (!untrustSourceApprovals(source, this.extensions.values(), on)) return false;
    this.emitChanged();
    this.requestRefresh();
    return true;
  }

  /**
   * Where the copy that runs for `id` provably came from, when that source is
   * not trusted yet: the one-time "Next time, trust everything from …?"
   * offer after a person turns it on (spec `flow-multiproject` §9.3, V9).
   *
   * @param id - The extension just approved.
   * @returns The `owner/repo` to offer, or null when there is nothing to offer.
   */
  trustOfferFor(id: string): string | null {
    const record = this.extensions.get(id);
    const source = record?.trustedOrigin?.source;
    if (!record || record.origin !== 'user' || !source) return null;
    const trusted = configManager.get('extensions').trustedSources ?? [];
    return trusted.some((entry) => entry.source === source) ? null : source;
  }

  /** Get a single extension by ID. */
  get(id: string): ExtensionRecord | undefined {
    return this.extensions.get(id);
  }

  /** Enable an extension: add to config, trigger compilation. */
  enable(id: string): Promise<ToggleExtensionResult> {
    return this.enqueue(() => this.enableNow(id));
  }

  /** {@link enable}'s body, run on the scan queue. */
  private async enableNow(id: string): Promise<ToggleExtensionResult> {
    // An id this manager has not seen may have just arrived on disk: the
    // marketplace plugin install enables each extension it carries right after
    // moving the plugin into place, before anything re-scanned (DOR-2383).
    // Already on the queue, so the re-scan runs here rather than behind it.
    if (!this.extensions.has(id)) await this.switchCopies();
    const record = this.extensions.get(id);
    if (!record) return null;
    if (record.status === 'incompatible' || record.status === 'invalid') return null;
    await this.recheckPin(record);

    record.status = 'enabled';
    const compileResult = await this.compiler.compile(record);
    const ok = applyCompileResult(record, compileResult);

    if (ok) {
      // Route through the deviation-list resolver so the correct list is
      // mutated (default-on core → `disabled`; everything else → `enabled`).
      const before = configManager.get('extensions');
      const next = setEnabled(id, true, before, this.coreExtensions);
      configManager.set('extensions', next);
      logConfigWrite(
        'the extensions manager',
        'extensions',
        before,
        configManager.get('extensions')
      );

      if (record.hasServerEntry || record.hasDataProxy) {
        this.serverLifecycle.resetRestarts(id);
        const serverResult = await this.serverLifecycle.initialize(id, record);
        if (!serverResult.ok) {
          logger.warn(`[Extensions] Server init failed for ${id}: ${serverResult.error}`);
        }
      }
    }

    this.emitChanged();
    return {
      extension: this.publicOf(record, configManager.get('extensions')),
      reloadRequired: true,
    };
  }

  /** Disable an extension: remove from config. */
  disable(id: string): Promise<ToggleExtensionResult> {
    return this.enqueue(() => this.disableNow(id));
  }

  /** {@link disable}'s body, run on the scan queue. */
  private async disableNow(id: string): Promise<ToggleExtensionResult> {
    const record = this.extensions.get(id);
    if (!record) return null;

    // Core extensions may be locked on (`canDisable: false`) — refuse to disable
    // them. Defense in depth behind the settings UI, which hides the toggle.
    if (record.origin === 'core' && this.coreExtensions.get(id)?.canDisable === false) {
      return null;
    }

    // Marked off BEFORE the stop: a start already under way checks this
    // record again before it stores its instance, so it leaves nothing
    // running, and the stop queued behind it releases anything it did start
    // (DOR-2685 review).
    record.status = 'disabled';

    // Route through the deviation-list resolver so the correct list is mutated.
    const before = configManager.get('extensions');
    const next = setEnabled(id, false, before, this.coreExtensions);
    configManager.set('extensions', next);
    logConfigWrite('the extensions manager', 'extensions', before, configManager.get('extensions'));

    await this.serverLifecycle.shutdown(id);

    record.bundleReady = false;
    record.error = undefined;

    this.emitChanged();
    return {
      extension: this.publicOf(record, configManager.get('extensions')),
      reloadRequired: true,
    };
  }

  /**
   * Record that a person approved this extension to run code inside the DorkOS
   * server process, then start it (DOR-516).
   *
   * Only the caller-facing surfaces may call this, and only after they have
   * established that a PERSON asked: the routes in `routes/extensions.ts` apply the
   * same bar `PATCH /api/config` applies to any `operator-only` setting. There is
   * deliberately no MCP tool for it — see `extension-load-policy.ts`.
   *
   * Starting the extension here is what makes one click enough. Approval alone
   * would leave a full-stack extension compiled but unmounted until the next
   * restart, which reads as the approval not having worked.
   *
   * @param id - Extension id to approve.
   * @param options.expectedDigest - The digest of the files the person was
   *   shown (DOR-3068); files that changed since are refused as stale.
   * @returns The updated public record, or `null` when no such extension exists.
   * @throws {ApprovalRefusedError} When the files changed since the card, or
   *   the copy must be pinned and its folder cannot be digested.
   */
  approveToRun(
    id: string,
    options: { expectedDigest?: string } = {}
  ): Promise<ExtensionRecordPublic | null> {
    return this.enqueue(() => this.approveToRunNow(id, options));
  }

  /** {@link approveToRun}'s body, run on the scan queue. */
  private async approveToRunNow(
    id: string,
    options: { expectedDigest?: string }
  ): Promise<ExtensionRecordPublic | null> {
    const record = this.extensions.get(id);
    if (!record) return null;

    // The approval is for THIS copy (DOR-2383) and, unless it keeps path trust,
    // for its files as they are on disk right now (DOR-3068).
    if (!(await extensionFolderExists(record.path))) {
      throw new ApprovalRefusedError('stale', 'Its folder is gone.');
    }
    const extensions = configManager.get('extensions');
    const live = await liveDigestOf(record);
    if (options.expectedDigest !== undefined && live !== options.expectedDigest) {
      throw new ApprovalRefusedError('stale', 'Its files changed since you saw it.');
    }
    record.currentDigest = live ?? undefined;
    const previous = extensions.approvedSources?.[id];
    const authorHome =
      previous && isSameStoredCopy(record, previous) ? previous.authorHome : undefined;
    const source = approvalFor(record, { digest: live, authorHome, byPerson: true });
    if (!source) {
      throw new ApprovalRefusedError('unpinnable', await whyUnpinnable(record));
    }
    record.pinnedDigest = source.digest;
    record.runPath = undefined;
    // Path trust covers the server half only: the yes pins the screen half to
    // the exact bundle built from the files now.
    if (isPathTrustApproval(source) && record.bundleReady) {
      // Built from a verified copy of exactly the files checked above.
      // A refused yes leaves the record as it was (no `changed` mark).
      if (!live || !(await runFromSnapshot(this.dorkHome, record, live, false))) {
        throw new ApprovalRefusedError('stale', 'Its files changed while DorkOS checked them.');
      }
      applyCompileResult(record, await this.compiler.compile(record));
      if (record.clientDigest) source.clientDigest = record.clientDigest;
    }
    const dismissed = extensions.dismissedApprovals ?? {};
    // The yes covers the permission set it declares right now and nothing
    // wider (DOR-2686): recorded beside the copy, so a later version that
    // asks for more waits for the person again.
    const declared = declaredSet(record.manifest);
    const permissions = extensions.approvedPermissions ?? {};
    const permissionsChanged = !isSamePermissionSet(declared, permissions[id]);
    const sourceChanged = JSON.stringify(previous ?? null) !== JSON.stringify(source);
    if (
      !isApprovedCopy(record, extensions) ||
      dismissed[id] ||
      permissionsChanged ||
      sourceChanged
    ) {
      // A "Not now" for this id is answered by the approval, so it goes too
      // (DOR-2517): a later withdrawal plus reinstall asks again rather than
      // staying silenced by a decline the person has since reversed. A yes to
      // another copy drops the old copy's rooms and agents (DOR-4573).
      configManager.set('extensions', withRunApproval(extensions, id, source, declared));
      logConfigWrite(
        'approving an extension to run',
        'extensions',
        extensions,
        configManager.get('extensions')
      );
    }

    // A yes to these exact files runs them from their verified snapshot,
    // from the first start on, and the browser half is built from it again.
    await placeSnapshots(this.dorkHome, [record], configManager.get('extensions'), live);
    if (record.bundleReady) applyCompileResult(record, await this.compiler.compile(record));

    if (this.needsServer(record)) {
      this.serverLifecycle.resetRestarts(id);
      const result = await this.serverLifecycle.initialize(id, record);
      if (!result.ok) {
        logger.warn(`[Extensions] Server init after approval failed for ${id}: ${result.error}`);
      }
    }

    this.emitChanged();
    return this.publicOf(record, configManager.get('extensions'));
  }

  /**
   * Record that a person said "Not now" to this extension in the Activity
   * inbox (DOR-2517).
   *
   * **Never destructive.** It uninstalls, disables and revokes nothing — the
   * extension stays exactly as it was, and Settings → Extensions can still turn
   * it on. It only stops the inbox asking about this copy at this version.
   *
   * Refuses when the copy on disk is not the one the person was shown: an
   * answer to an out-of-date row must not silence something they never saw.
   * Only the caller-facing route may call this, after the same person bar that
   * guards approving (`http-capabilities/extension-approve-capabilities.ts`).
   *
   * @param id - Extension id.
   * @param expected - The path and version the person's row showed.
   * @returns `{ ok: true }`, or why it refused.
   */
  dismissApproval(
    id: string,
    expected: ExpectedCopy
  ): { ok: true } | { ok: false; reason: DismissApprovalRefusal } {
    const record = this.extensions.get(id);
    if (!record) return { ok: false, reason: 'not_found' };
    if (record.origin === 'core') return { ok: false, reason: 'core' };
    if (!isExpectedCopy(record, expected)) return { ok: false, reason: 'stale' };

    this.recordDismissal(record, 'declining an extension for now');
    this.emitChanged();
    return { ok: true };
  }

  /**
   * Record that the person put this exact copy off (`withDismissal`).
   *
   * @param record - The copy.
   * @param subsystem - What the config log names as the writer.
   */
  private recordDismissal(record: ExtensionRecord, subsystem: string): void {
    const before = configManager.get('extensions');
    configManager.set('extensions', withDismissal(before, record));
    logConfigWrite(subsystem, 'extensions', before, configManager.get('extensions'));
  }

  /**
   * Withdraw a person's approval for this extension to run code in the server, and
   * stop it immediately.
   *
   * Withdrawing is not the same as disabling: the extension stays on, but none of
   * its code runs until a person turns it on again.
   *
   * "Stop it" is also an answer to the Activity inbox's question (DOR-2517), so it
   * records a "Not now" for this exact copy first: the ask does not come straight
   * back to the bell, and returns only when the copy's source or version changes.
   * Written before the approval is dropped, so no change listener ever sees the
   * copy unapproved and not yet put off.
   *
   * @param id - Extension id to revoke.
   * @returns The updated public record, or `null` when no such extension exists.
   */
  revokeRunApproval(id: string): Promise<ExtensionRecordPublic | null> {
    return this.enqueue(async () => {
      const record = this.extensions.get(id);
      if (!record) return null;
      if (record.origin === 'user') this.recordDismissal(record, 'stopping an extension');
      await this.forgetRunApprovalNow(id);
      return this.publicOf(record, configManager.get('extensions'));
    });
  }

  /**
   * Drop a stored run approval and stop the extension, for an id whose code is
   * being REPLACED or removed rather than judged (DOR-516).
   *
   * The marketplace uninstall flow calls this for every extension a removed
   * package bundled, and, on an update, for every extension the new version no
   * longer carries (DOR-2383: an update from the same package keeps the rest).
   * Without it, `marketplace_install` — tier `act`, always allowed — could put
   * any code at all behind an approval a person gave to something else.
   *
   * Unlike {@link revokeRunApproval} this needs no discovery record: by the time
   * an uninstall runs, the extension's files may already be staged away, and the
   * approval has to be forgotten regardless.
   *
   * @param id - Extension id whose approval is no longer about the code on disk.
   * @param installRoot - The package being removed, when an uninstall asks. An
   *   approval recorded for a copy outside it is about another package that
   *   carries the same id (DOR-2383), so it is kept, and that copy keeps running.
   */
  forgetRunApproval(id: string, installRoot?: string): Promise<void> {
    return this.enqueue(() => this.forgetRunApprovalNow(id, installRoot));
  }

  /** {@link forgetRunApproval}'s body, run on the scan queue. */
  private async forgetRunApprovalNow(id: string, installRoot?: string): Promise<void> {
    // A "Not now" (or "Stop it") recorded for a copy inside the package being
    // removed goes with it (DOR-2517): a reinstall is a new decision, even at
    // the same version and path. One recorded for a copy elsewhere is about
    // another package and stays. `revokeRunApproval` passes no install root,
    // so the dismissal it just recorded is never undone here.
    const dismissal = configManager.get('extensions').dismissedApprovals?.[id];
    if (installRoot && dismissal && isRealPathWithin(dismissal.path, installRoot)) {
      const before = configManager.get('extensions');
      const remaining = { ...(before.dismissedApprovals ?? {}) };
      delete remaining[id];
      configManager.set('extensions', { ...before, dismissedApprovals: remaining });
      logConfigWrite(
        'forgetting a "Not now" for an extension being removed',
        'extensions',
        before,
        configManager.get('extensions')
      );
    }

    const extensions = configManager.get('extensions');
    const sources = extensions.approvedSources ?? {};
    const recorded = sources[id];
    // The approval was given to a trusted origin (§9.1), and another copy of
    // that origin with the same files stays installed elsewhere: the person's
    // decision covers that copy too, so it moves there instead of being lost
    // with this one. A copy with other files (another version) was never
    // approved, so it inherits nothing (DOR-4895).
    const heir = approvalHeirOf(id, recorded, installRoot, [
      ...this.extensions.values(),
      ...this.shadowed,
    ]);
    if (heir) {
      configManager.set('extensions', {
        ...extensions,
        // Named by its files (DOR-3068): a digest-less approval runs nothing.
        approvedSources: {
          ...sources,
          [id]: { ...approvedSourceOf(heir), digest: heir.currentDigest },
        },
      });
      logConfigWrite(
        'moving an extension approval to another copy from the same source',
        'extensions',
        extensions,
        configManager.get('extensions')
      );
      await this.serverLifecycle.shutdown(id);
      this.emitChanged();
      return;
    }
    const kept = keptForAnotherCopy(recorded, this.extensions.get(id), installRoot);
    if (kept) {
      logger.info(`[Extensions] Left ${id} as it is: ${kept}, not in ${installRoot}`);
      return;
    }
    const permissions = extensions.approvedPermissions ?? {};
    if (extensions.approvedToRun.includes(id) || sources[id] || permissions[id]) {
      // The permission set goes with the approval it described (DOR-2686): a
      // set left behind would be read against whatever is approved next. So do
      // the rooms (DOR-3017) and the agent (DOR-3325) a person picked for it.
      configManager.set('extensions', {
        ...extensions,
        approvedToRun: extensions.approvedToRun.filter((eid) => eid !== id),
        approvedSources: withoutExtension(sources, id),
        approvedPermissions: withoutExtension(permissions, id),
        ...withoutPersonChoices(extensions, id),
      });
      logConfigWrite(
        'withdrawing an extension run approval',
        'extensions',
        extensions,
        configManager.get('extensions')
      );
      logger.info(`[Extensions] Forgot the run approval for ${id} — its code is being replaced`);
    }

    const name = this.extensions.get(id)?.manifest.name ?? id;
    await this.serverLifecycle.shutdown(id);
    // Removed, not stopped: a per-tool setting kept for its tools must not
    // carry over to whatever is installed under this id next (DOR-2685).
    if (installRoot) await forgetToolSettings(this.forgetToolPermissions, id, name);
    this.emitChanged();
  }

  /**
   * Run `job` between scans, so no scan reads what it changes half-done: an
   * approved update lands its files and moves their pins in one turn (DOR-4987).
   * The job must not wait on another queued job.
   */
  betweenScans<T>(job: () => Promise<T>): Promise<T> {
    return this.enqueue(job);
  }

  /** Every copy the last scan found, shadowed ones too. */
  listCopies(): ExtensionRecord[] {
    return [...this.extensions.values(), ...this.shadowed];
  }

  /** Initialize server-side extension code (delegated to server lifecycle). */
  initializeServer(id: string): Promise<{ ok: boolean; error?: string }> {
    return this.enqueue(async () => {
      const record = this.extensions.get(id);
      if (!record) return { ok: false, error: 'Extension not found' };
      await this.recheckPin(record);
      return this.serverLifecycle.initialize(id, record);
    });
  }

  /** Shut down a server-side extension (delegated to server lifecycle). */
  async shutdownServer(id: string): Promise<void> {
    return this.serverLifecycle.shutdown(id);
  }

  /** Get the HTTP handler for a server-side extension's `/api/ext/<id>/*`. */
  getServerHandler(id: string): ExtensionHttpHandler | null {
    return this.serverLifecycle.getHandler(id);
  }

  /** How the media route asks a running extension for a video (DOR-4321), or null. */
  readonly getMediaFetch = (id: string) => this.serverLifecycle.mediaFetch(id);

  /**
   * Read a compiled bundle for serving to the client.
   *
   * ## The client half of the load approval (DOR-516)
   *
   * An extension a person has not approved has no bundle here, exactly as if it
   * had never compiled. The approval gate is at this one method rather than in the
   * client loader because this is the choke point: `GET /api/extensions/:id/bundle`
   * is the only way a bundle reaches a browser, and anything that fetches that URL
   * directly has to come through here too.
   *
   * Running in the browser is not a lesser kind of running. The bundle is
   * same-origin JavaScript on the app page, so it inherits the person's session
   * on every request it makes — including `PUT /api/extensions/<id>/run-approval`,
   * which would let an agent's own client code approve the agent's server code. It
   * is also on the very screen a person opens to decide. Serving it before the
   * decision was the whole gap.
   *
   * @param id - Extension id.
   * @returns The compiled bundle, or `null` when there is nothing this caller may
   *   be given — not compiled, or not approved to run.
   */
  async readBundle(id: string): Promise<string | null> {
    const record = this.extensions.get(id);
    if (!record || !['compiled', 'active'].includes(record.status) || !record.sourceHash) {
      return null;
    }
    await this.recheckPin(record);
    const approvals = configManager.get('extensions');
    // Never read for a copy that may not run, and judged on the exact bytes
    // served: new screen code waits for a person under path trust (DOR-3068).
    const runs = mayRunExtensionCode(record, approvals);
    const bundle = runs ? await this.compiler.readBundle(id, record.sourceHash) : null;
    if (!runs || (bundle && !mayLoadClientHalf(record, approvals, bundleDigestOf(bundle)))) {
      logger.warn(`[Extensions] Bundle withheld for ${id}: waiting for a person to approve it`);
      return null;
    }
    return bundle;
  }

  /** Report that a client has activated an extension. */
  reportActivated(id: string): void {
    const record = this.extensions.get(id);
    if (record && record.status === 'compiled') {
      record.status = 'active';
    }
  }

  /** Report that activation failed for an extension. */
  reportActivateError(id: string, error: string): void {
    const record = this.extensions.get(id);
    if (record) {
      record.status = 'activate_error';
      record.error = { code: 'activate_error', message: error };
    }
  }

  /**
   * Update the CWD and return the diff of extension IDs (added/removed).
   *
   * A cwd that is already the current one changes nothing, so it re-scans
   * nothing: the app announces its working directory once per page load
   * (`POST /api/extensions/cwd-changed`), and that is almost always the
   * directory the server booted with. That second discovery pass existed to
   * answer a question nobody asked, and re-printed the first pass's warnings
   * doing it (DOR-1336).
   *
   * The trade, stated plainly: opening a page no longer re-scans the extensions
   * directories, so an extension folder dropped in by hand while the server runs
   * shows up when something asks for a scan — the Reload button
   * (`POST /api/extensions/rescans`), the `reload_extensions` tool, or an actual
   * change of working directory — rather than on the next page load.
   *
   * @param newCwd - The working directory now in effect, or `null` for none.
   */
  async updateCwd(newCwd: string | null): Promise<{ added: string[]; removed: string[] }> {
    if (isSameCwd(newCwd, this.currentCwd)) {
      return { added: [], removed: [] };
    }

    const oldIds = new Set(this.extensions.keys());
    this.currentCwd = newCwd;
    await this.reload();
    const newIds = new Set(this.extensions.keys());

    return {
      added: [...newIds].filter((id) => !oldIds.has(id)),
      removed: [...oldIds].filter((id) => !newIds.has(id)),
    };
  }

  /** Remove the snapshots nothing runs from or names (`extension-snapshot-placement.ts`). */
  private tidySnapshots(): Promise<void> {
    return collectUnusedSnapshots(
      this.dorkHome,
      this.extensions.values(),
      configManager.get('extensions')
    );
  }

  /**
   * Re-read a digest-pinned copy's live files before a load (DOR-3068). On a
   * change, its server half stops and it waits, so an edit made after the
   * last scan never runs; a change no scan has seen yet asks for one.
   */
  private async recheckPin(record: ExtensionRecord): Promise<void> {
    if (await recheckAtItsLevel(this.dorkHome, record, () => this.requestRefresh())) return;
    logger.warn(`[Extensions] ${record.id} changed since a person approved it; it waits for them`);
    await this.serverLifecycle.shutdown(record.id);
    this.emitChanged();
  }

  /** Whether a compiled extension needs server-side initialization. */
  private needsServer(record: ExtensionRecord): boolean {
    return (
      (record.hasServerEntry || record.hasDataProxy) &&
      ['compiled', 'active'].includes(record.status)
    );
  }
}
