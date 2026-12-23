/**
 * Plugin install flow.
 *
 * Owns the per-package logic for installing a `type: 'plugin'` package: copy
 * the package contents into a staging directory, compile every bundled
 * extension, then atomically activate the staging directory onto the install
 * root and enable each compiled extension. The cross-cutting transaction
 * lifecycle (staging dir creation, target backup, cleanup on failure) is
 * delegated to {@link runTransaction} from `../transaction`. The shared
 * discover + compile machinery lives in `../lib/staged-extensions`.
 *
 * @module services/marketplace/flows/install-plugin
 */
import { realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { ExtensionRecord } from '@dorkos/extension-api';
import type { PluginPackageManifest } from '@dorkos/marketplace';
import type { Logger } from '@dorkos/shared/logger';
import { atomicMove } from '../lib/atomic-move.js';
import { leavesAppsOut } from '../lib/extension-scope.js';
import { installFolderDigest } from '../lib/install-digest.js';
import { installRootDirForType } from '../lib/install-roots.js';
import { installStagedNpmDependencies } from '../lib/npm-dependencies.js';
import { isKeptVersionTree } from '../previous/kept-version.js';
import { stagePackageContents } from '../lib/stage-package.js';
import {
  compileStagedExtensions,
  discoverExtensionIds,
  discoverStagedExtensions,
} from '../lib/staged-extensions.js';
import { flowOwnership } from '../lib/flow-ownership.js';
import {
  ApprovalCarry,
  landedOnlyWhatWasSeen,
  planApprovalCarry,
  type ApprovedPackage,
  type CarryContext,
  type LandedCarry,
  type UpdateApprovalsPort,
} from './approval-carry.js';
import { runTransaction } from '../transaction.js';
import type { InstallRequest, InstallResult } from '../types.js';
import { reportExtensionInstalled } from '../../../lib/telemetry-events/product-events.js';

/**
 * Structural interface for the extension compiler dependency. Mirrors the
 * shape of {@link ../../extensions/extension-compiler.ExtensionCompiler}'s
 * `compile` method but is declared locally so the flow can be exercised
 * with lightweight test doubles.
 */
export interface ExtensionCompilerLike {
  compile(
    record: ExtensionRecord
  ): Promise<
    | { code: string; sourceHash: string }
    | { error: { code: string; message: string }; sourceHash: string }
  >;
}

/**
 * Structural interface for the extension manager dependency. Mirrors the
 * `enable`/`disable` methods the install flow needs: `enable` activates the
 * freshly-staged package's extensions, and `disable` retires extensions a
 * reinstalled version dropped (see {@link PluginInstallFlow.install}).
 */
export interface ExtensionManagerLike {
  enable(id: string): Promise<unknown>;
  disable(id: string): Promise<unknown>;
  /**
   * Drop the person's approval to run this extension, because the copy it was
   * given to is gone (DOR-516, DOR-2383). `installRoot` limits it to an approval
   * recorded for a copy inside that package.
   */
  forgetRunApproval(id: string, installRoot?: string): Promise<void>;
  /**
   * Ask for a background re-scan that moves any id whose running copy changed
   * onto its new copy (spec `flow-multiproject` §9.2). Optional: a manager
   * without it is only ever told about ids through {@link enable}.
   */
  requestRefresh?(): void;
}

/** Constructor dependencies for {@link PluginInstallFlow}. */
export interface PluginFlowDeps {
  /** Resolved DorkOS data directory (see `.claude/rules/dork-home.md`). */
  dorkHome: string;
  /** Compiler used to bundle each `.dork/extensions/<id>` directory. */
  extensionCompiler: ExtensionCompilerLike;
  /** Manager used to enable each compiled extension after activation. */
  extensionManager: ExtensionManagerLike;
  /** Logger for diagnostic output. */
  logger: Logger;
  /**
   * The extension side of an approved update's carry (DOR-4987), wired by
   * the composition root. Optional: without it, an update's mini apps ask
   * again in Activity.
   */
  updateApprovals?: UpdateApprovalsPort;
}

/**
 * Plugin install orchestrator.
 *
 * One instance is constructed per server runtime and shared across all
 * plugin installs. Every {@link install} call runs through {@link runTransaction}
 * so that staging directories are always cleaned up and, on a reinstall, the
 * previous installation at the target is restored if activation fails.
 *
 * On a reinstall (the install target already exists), any extension the
 * previous version bundled but the new version dropped is disabled after the
 * new set activates, so no extension is left enabled pointing at a bundle that
 * is no longer on disk.
 */
export class PluginInstallFlow {
  constructor(private readonly deps: PluginFlowDeps) {}

  /**
   * Install a plugin package that has already been validated and downloaded.
   *
   * On a reinstall (`installRoot` already exists), the previous install's
   * bundled extension IDs are captured before the transaction moves the old
   * target aside. After the new set activates and enables successfully, any
   * extension the new version dropped is disabled — otherwise it would stay
   * registered against a bundle that is no longer on disk (a dangling
   * extension). The disable runs only on the success path, so a rolled-back
   * activation leaves the restored prior install's extensions untouched.
   *
   * @param packagePath - Absolute path to the staged package source directory.
   * @param manifest - Validated plugin manifest read from the package.
   * @param opts - Install request options (currently only `projectPath`).
   * @returns The full {@link InstallResult} reporting where the package landed.
   */
  async install(
    packagePath: string,
    manifest: PluginPackageManifest,
    opts: Pick<InstallRequest, 'projectPath' | 'ownership' | 'approvalCarry' | 'installRoot'>
  ): Promise<InstallResult> {
    const installRoot = computeInstallRoot(this.deps.dorkHome, manifest, opts.projectPath);
    // Only a plan the update made, for this very folder (DOR-4987).
    const carry =
      opts.approvalCarry instanceof ApprovalCarry && opts.approvalCarry.installRoot === installRoot
        ? opts.approvalCarry
        : undefined;
    const { ownership, finish } = flowOwnership(manifest, opts);
    // A plugin that keeps its apps for all agents leaves them out here (DOR-3539).
    const omitApps = leavesAppsOut(manifest, opts.projectPath, this.deps.dorkHome);

    // Capture the prior install's bundled extension IDs BEFORE the transaction
    // moves the existing target aside. Empty for a fresh install.
    const priorExtensionIds = await discoverExtensionIds(installRoot);

    // Filled during `stage` by the npm dependency step and read by `activate`.
    // Both run inside the transaction, so a rolled-back install never reports
    // a dependency note for a package that did not land.
    const warnings: string[] = [];

    // Set once an approved update's pins moved, so a rollback after the move
    // puts them back (DOR-4987).
    let landed: LandedCarry | undefined;
    let result: InstallResult;
    try {
      result = await runTransaction<InstallResult>({
        name: `install-plugin-${manifest.name}`,
        target: installRoot,
        stage: (staging) => this.stage(staging.path, packagePath, installRoot, warnings, omitApps),
        activate: (staging) =>
          this.activate(staging.path, installRoot, manifest, warnings, carry, (done) => {
            landed = done;
          }),
        ownership,
      });
    } catch (err) {
      // The old files are back, so the approvals that named them are too.
      await landed?.revert().catch((revertErr: unknown) => {
        this.deps.logger.warn(
          `[install-plugin] Could not put ${manifest.name}'s mini app approvals back after a failed update: ${revertErr instanceof Error ? revertErr.message : String(revertErr)}`
        );
      });
      throw err;
    }

    // Success path only: retire extensions the reinstalled version dropped.
    // Runs after activation so a rolled-back install never disables the
    // restored prior install's extensions.
    if (omitApps) {
      await this.forgetLeftOutApprovals(priorExtensionIds, installRoot);
    } else {
      await this.disableDroppedExtensions(priorExtensionIds, installRoot);
    }
    await this.reportNewExtensions(priorExtensionIds, installRoot, opts.installRoot !== undefined);

    return finish(result);
  }

  /**
   * Report the anonymous `extension_installed` usage event (DOR-5002) once per
   * mini app this install newly added, after the install is saved. An update
   * (which names the install root it replaces) adds none. Never throws.
   */
  private async reportNewExtensions(
    priorExtensionIds: string[],
    installRoot: string,
    isUpdate: boolean
  ): Promise<void> {
    if (isUpdate) return;
    try {
      const prior = new Set(priorExtensionIds);
      for (const id of await discoverExtensionIds(installRoot)) {
        if (!prior.has(id)) reportExtensionInstalled('marketplace');
      }
    } catch {
      // Telemetry must never fail a completed install.
    }
  }

  /**
   * Plan which mini app approvals an approved update of this plugin may move
   * to its new files (DOR-4987). Call it before anything is removed.
   *
   * @param manifest - The new version's manifest; names the install folder.
   * @param projectPath - The project, for a project install.
   * @param ids - The extension ids the new version carries.
   * @param approved - The staged package and the content hash the person approved.
   * @param update.installRoot - The folder the update check found. Nothing is
   *   carried unless the new version installs into exactly that folder.
   * @param update.context - The update, for the carry's audit line.
   * @returns The plan, or undefined when nothing may be carried.
   */
  async planApprovalCarry(
    manifest: PluginPackageManifest,
    projectPath: string | undefined,
    ids: readonly string[],
    approved: ApprovedPackage,
    update: { installRoot: string | undefined; context: CarryContext }
  ): Promise<ApprovalCarry | undefined> {
    const port = this.deps.updateApprovals;
    if (!port) return undefined;
    const installRoot = computeInstallRoot(this.deps.dorkHome, manifest, projectPath);
    if (update.installRoot === undefined || !sameFolder(installRoot, update.installRoot)) {
      return undefined;
    }
    return planApprovalCarry(installRoot, ids, port, approved, update.context);
  }

  /**
   * For an install that left the package's apps out (DOR-3539): forget the
   * approvals of the apps this folder carried before, and turn nothing off.
   * The package did not drop its apps; they run from another copy, normally
   * the install for all agents. `disable` works by id, so it would stop that
   * copy for every agent. An approval for this folder's old copy must not
   * outlive it: an app that later turns up here asks again.
   *
   * Only ids the folder really carried: for any other id, the call would also
   * stop the running copy's server and drop its tool settings. An update has
   * already done this in its uninstall half (`appsLeftOut`), so it reaches
   * here with none. Best-effort, like {@link disableDroppedExtensions}.
   */
  private async forgetLeftOutApprovals(
    priorExtensionIds: string[],
    installRoot: string
  ): Promise<void> {
    for (const id of priorExtensionIds) {
      try {
        await this.deps.extensionManager.forgetRunApproval(id, installRoot);
      } catch (err) {
        this.deps.logger.warn(
          `[install-plugin] Could not forget this folder's approval for ${id} (install already succeeded): ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  /**
   * Disable, and forget the approval to run, every extension the previous
   * install bundled that the newly activated install no longer ships. Extensions that persist across the
   * reinstall are left alone — {@link activate} has already re-enabled and
   * recompiled them against the new bundle. Each `disable` is best-effort:
   * a failure is logged but does not fail the completed install.
   */
  private async disableDroppedExtensions(
    priorExtensionIds: string[],
    installRoot: string
  ): Promise<void> {
    if (priorExtensionIds.length === 0) return;
    // This runs AFTER the transaction has already committed the new package, so a
    // failure here must never bubble out of `install()` — the update path
    // (marketplace-installer) treats any rejection as "the install failed" and
    // would report failure for a reinstall that actually succeeded. Everything
    // below is best-effort: log and continue, so one failing teardown neither
    // fails the completed install nor skips the remaining dropped extensions.
    let currentExtensionIds: Set<string>;
    try {
      currentExtensionIds = new Set(await discoverExtensionIds(installRoot));
    } catch (err) {
      this.deps.logger.warn(
        `[install-plugin] Could not read the reinstalled extensions to compute the dropped set; skipping extension cleanup: ${err instanceof Error ? err.message : String(err)}`
      );
      return;
    }
    for (const id of priorExtensionIds) {
      if (currentExtensionIds.has(id)) continue;
      try {
        await this.deps.extensionManager.disable(id);
        // A dropped extension loses its approval too (DOR-2383): if a later
        // version brings it back, that is new code, and it asks again.
        await this.deps.extensionManager.forgetRunApproval(id, installRoot);
        this.deps.logger.info(`[install-plugin] Disabled dropped extension ${id}`);
      } catch (err) {
        this.deps.logger.warn(
          `[install-plugin] Failed to disable dropped extension ${id} (install already succeeded): ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  /**
   * Copy the package into the staging directory, install any npm dependencies
   * it declares, and compile every bundled extension. Throws on any compile
   * error so the transaction wrapper tears the staging dir down before
   * {@link activate} ever runs. The copy strips symlinks
   * ({@link stagePackageContents}) so a malicious package cannot smuggle a link
   * that escapes the install root (DOR-279).
   *
   * The npm step runs here, on the staged tree, so the `node_modules` it
   * creates is activated by the same atomic move as the package files —
   * a rolled-back install leaves neither behind (DOR-1341). It never throws:
   * a dependency problem is reported as a warning on the install result, not
   * as a failed install (see `lib/npm-dependencies.ts`).
   */
  private async stage(
    stagingDir: string,
    packagePath: string,
    installRoot: string,
    warnings: string[],
    omitApps: boolean
  ): Promise<void> {
    await stagePackageContents(packagePath, stagingDir, this.deps.logger, { omitApps });
    // Asked of the file system itself, not of a spelling: a name it folds onto
    // `.dork/extensions` that a lowercase match missed would still be read by
    // discovery (DOR-3539).
    if (omitApps && (await discoverExtensionIds(stagingDir)).length > 0) {
      throw new Error(
        'This package keeps its apps for all agents, but one was still staged for this project.'
      );
    }
    warnings.push(
      ...(await installStagedNpmDependencies({
        frozenLockfile: isKeptVersionTree(packagePath),
        stagingDir,
        installPath: installRoot,
        logger: this.deps.logger,
      }))
    );
    await compileStagedExtensions(
      stagingDir,
      this.deps.extensionCompiler,
      this.deps.logger,
      '[install-plugin]',
      // Discovery names a plugin by its install folder; match it (DOR-3537).
      path.basename(installRoot)
    );
  }

  /**
   * Tell the extension system an install finished recording where it came
   * from. The installer writes the install's sidecar and its project record
   * only after the plugin is in place, and those two are what prove a copy's
   * trusted origin (spec `flow-multiproject` §9.1), so a copy that should now
   * take over from an older one of the same origin is picked up here, not at
   * the next unrelated re-scan. It runs after the install answers.
   */
  refreshExtensionCopies(): void {
    this.deps.extensionManager.requestRefresh?.();
  }

  /**
   * Atomically move the staging directory onto the install root, then enable
   * every bundled extension. The atomic move falls back to copy + remove on
   * `EXDEV` (cross-filesystem rename) so installs work when `os.tmpdir()`
   * lives on a different volume than `dorkHome`.
   *
   * The whole staged folder is digested first, AFTER the npm step and every
   * staged write and BEFORE the move: it is the one moment the files are
   * provably DorkOS's own, and the installer keeps the digest in a project
   * install's record (spec `flow-multiproject` §9.1).
   *
   * An approved update moves on the extension scan queue, and the mini app
   * approvals it may carry move to the landed files in the same turn
   * (DOR-4987), so no scan asks about files the person just approved.
   */
  private async activate(
    stagingDir: string,
    installRoot: string,
    manifest: PluginPackageManifest,
    warnings: string[],
    carry?: ApprovalCarry,
    onLanded?: (landed: LandedCarry) => void
  ): Promise<InstallResult> {
    const staged = await installFolderDigest(stagingDir);
    await mkdir(path.dirname(installRoot), { recursive: true });
    const move = () => atomicMove(stagingDir, installRoot);
    const port = this.deps.updateApprovals;
    if (carry && staged.kind === 'digest' && port) {
      const landed = staged.digest;
      const done = await port.land(
        carry.planned,
        installRoot,
        landed,
        async () => {
          await move();
          // The files landed: a check that cannot read them moves no pin.
          return landedOnlyWhatWasSeen(carry, landed).catch(() => false);
        },
        carry.context
      );
      onLanded?.(done);
      const { moved } = done;
      if (moved > 0) {
        this.deps.logger.info(
          `[install-plugin] Kept ${moved} mini app approval(s) for ${manifest.name}`
        );
      }
    } else {
      await move();
    }

    const extensions = await discoverStagedExtensions(installRoot);
    for (const ext of extensions) {
      await this.deps.extensionManager.enable(ext.id);
      this.deps.logger.info(`[install-plugin] Enabled extension ${ext.id}`);
    }

    return {
      ok: true,
      packageName: manifest.name,
      version: manifest.version,
      type: 'plugin',
      installPath: installRoot,
      manifest,
      warnings: [...warnings],
      dependencyWarnings: [...warnings],
      ...(staged.kind === 'digest' && { installDigest: staged.digest }),
    };
  }
}

/**
 * Compute the on-disk install root for a plugin. Project-local installs land
 * under `<projectPath>/.dork/plugins/<name>`; global installs under
 * `<dorkHome>/plugins/<name>`.
 */
function computeInstallRoot(
  dorkHome: string,
  manifest: PluginPackageManifest,
  projectPath: string | undefined
): string {
  if (projectPath) {
    return path.join(projectPath, '.dork', 'plugins', manifest.name);
  }
  return path.join(dorkHome, installRootDirForType(manifest.type), manifest.name);
}

/**
 * Whether two paths name one folder: their real paths when both exist, else
 * the paths as written.
 */
function sameFolder(a: string, b: string): boolean {
  try {
    return realpathSync.native(a) === realpathSync.native(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}
