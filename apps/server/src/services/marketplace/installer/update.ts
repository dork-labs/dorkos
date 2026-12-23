/**
 * Apply an update: the uninstall → remove → reinstall round trip, run under
 * the install target's lock by {@link MarketplaceInstaller.update}.
 *
 * @module services/marketplace/installer/update
 */
import type { ResolvedPackageSource } from '../package-resolver.js';
import { leavesAppsOut } from '../lib/extension-scope.js';
import { discoverExtensionIds } from '../lib/staged-extensions.js';
import {
  describeDisclosedEffects,
  disclosedEffectsOf,
  sameDisclosedEffects,
} from '../preview/disclosed-effects.js';
import type { InstallRequest, InstallResult } from '../types.js';
import { PersonCardYes } from '../flows/approval-carry.js';
import { DisclosureChangedError, InvalidPackageError } from './errors.js';
import type { InstallDispatcher } from './install-dispatch.js';
import type { InstallerDeps } from './marketplace-installer.js';
import { recordableContentHash, type OwnerConfirmedInstallContent } from './metadata.js';
import { assertInstallable, type PackageStager, type StagedPackage } from './staging.js';

/** Applies updates, on the installer's dependencies and its staging and install steps. */
export class InstallUpdater {
  constructor(
    private readonly deps: InstallerDeps,
    private readonly stager: PackageStager,
    private readonly dispatcher: InstallDispatcher
  ) {}

  /**
   * The uninstall → remove → reinstall round trip itself, with no
   * serialisation of its own.
   *
   * Split out from {@link MarketplaceInstaller.update} so that entry point is
   * one readable "find the target, then do it under that target's lock" pair.
   * Never call it directly: holding the lock across every step is what keeps a
   * concurrent install from landing in a gap between them.
   *
   * @param req - The install request being applied as an update.
   * @param resolved - The already-resolved package source, so the round trip
   *   and the lock above agree on the canonical package name.
   * @param confirmedContent - The new content identity held by the owner's confirmation, if any.
   * @param prestaged - An undo's kept previous version (DOR-4852), staged
   *   already; every check below holds it to the hash its card bound, under
   *   this same lock.
   * @internal
   */
  async applyUpdate(
    req: InstallRequest,
    resolved: ResolvedPackageSource,
    confirmedContent?: OwnerConfirmedInstallContent,
    prestaged?: StagedPackage
  ): Promise<InstallResult> {
    // Capture whether this package is the currently-applied Shape BEFORE the
    // uninstall half runs, so the post-install re-apply below knows to fire.
    const wasActiveShape =
      this.deps.shapeUpdateHooks?.getActiveShapeName() === resolved.packageName;

    // Stage the new version BEFORE anything is removed, and install exactly
    // that one below (DOR-2195). A failed resolve or fetch now leaves the old
    // version in place, and nothing can land between the check and the install.
    const staged = prestaged ?? (await this.stager.stageAndValidate(resolved, req));

    // The new version must still be the package being updated. Its manifest
    // name picks the folder it installs into, so a source that ships a version
    // named after another installed package would land in that package's place,
    // and its approvals would move to code nobody approved.
    if (staged.manifest.name !== resolved.packageName) {
      throw new InvalidPackageError([
        `This update of "${resolved.packageName}" is a package named "${staged.manifest.name}", so it was not installed. "${resolved.packageName}" is unchanged.`,
      ]);
    }

    // Every refusal that depends only on the new version's content runs here,
    // before the uninstall, so a version that can never install leaves the old
    // one installed rather than removed (DOR-2245 delta review). The install
    // half runs the same checks again; they pass the second time by definition.
    await assertInstallable(staged, this.deps.dorkosVersion);

    // An approved update: check what the new version declares against what
    // the person approved, still before the uninstall, so a refusal leaves the
    // package untouched rather than removed.
    if (req.approvedDisclosure !== undefined) {
      const preview = await this.deps.previewBuilder.build(staged.packagePath, staged.manifest, {
        projectPath: req.projectPath,
      });
      const resolvedDisclosure = disclosedEffectsOf(preview);
      if (!sameDisclosedEffects(req.approvedDisclosure, resolvedDisclosure)) {
        throw new DisclosureChangedError(
          describeDisclosedEffects(req.approvedDisclosure),
          describeDisclosedEffects(resolvedDisclosure)
        );
      }
    }

    if (
      req.approvedContentHash !== undefined &&
      (await recordableContentHash(staged.packagePath)).contentHash !== req.approvedContentHash
    ) {
      throw new DisclosureChangedError('the files you were shown', 'different files');
    }

    // The extensions the new version still carries. For an update a person
    // approved by its files on its own card, plan now, while the old files are
    // whole, which of their approvals the update may move to the new ones
    // (DOR-4987): the card's yes then covers the new code too, instead of a
    // second ask in Activity. Any other update installs, and its mini apps
    // ask there (DOR-5660).
    const retainedExtensionIds = await discoverExtensionIds(staged.packagePath);
    const cardYes = req.cardYes instanceof PersonCardYes ? req.cardYes : undefined;
    // A project install that leaves the apps out lands none here (DOR-3539), so
    // it has no approval to carry, and the uninstall half keeps none of this
    // folder's: it forgets each one and turns nothing off, since the apps run
    // from the install for all agents.
    const appsLeftOut = leavesAppsOut(staged.manifest, req.projectPath, this.deps.dorkHome);
    const approvalCarry =
      cardYes &&
      req.approvedContentHash !== undefined &&
      staged.manifest.type === 'plugin' &&
      !appsLeftOut
        ? await this.deps.pluginFlow.planApprovalCarry(
            staged.manifest,
            req.projectPath,
            retainedExtensionIds,
            { packagePath: staged.packagePath, contentHash: req.approvedContentHash },
            {
              installRoot: req.installRoot,
              context: {
                packageName: resolved.packageName,
                ...(staged.manifest.displayName && {
                  packageDisplayName: staged.manifest.displayName,
                }),
                ...(cardYes.fromVersion !== undefined && { fromVersion: cardYes.fromVersion }),
                toVersion: staged.manifest.version,
                contentHash: req.approvedContentHash,
                approvedBy: cardYes.approvedBy,
              },
            }
          )
        : undefined;

    // 2. Uninstall as the first half of a replace (DOR-2245): only the
    //    package's own files leave, in place and journaled; the person's files
    //    and the pruned installed-files record stay in the root. `replacing`
    //    keeps `ui.shapes.active` intact and an agent package's agent on the
    //    team: the same package lands back here moments later.
    //    The extensions the new version still carries keep their approval
    //    (DOR-2383): the same copy lands back at the same path. Ones it drops
    //    are turned off and forgotten by the uninstall.
    await this.deps.uninstallFlow.uninstall({
      name: resolved.packageName,
      purge: false,
      projectPath: req.projectPath,
      replacing: true,
      retainedExtensionIds: appsLeftOut ? [] : retainedExtensionIds,
      ...(appsLeftOut && { appsLeftOut }),
      ...(req.installRoot !== undefined && { installRoot: req.installRoot }),
    });

    // 3. Reinstall exactly the version staged and checked above. Its
    //    transaction carries the person's files over from the root the
    //    uninstall left, and restores that root exactly if it fails.
    //
    //    Pre-existing residual, unchanged: a failed install leaves the package
    //    uninstalled (its person files and record in place, so a retry picks
    //    them up). When the update targeted the ACTIVE Shape,
    //    `ui.shapes.active` still points at it; the next apply 404s honestly
    //    and the switcher offers a re-install, where an auto-clear would
    //    silently discard the person's place.
    const installResult = await this.dispatcher.installStaged(
      // Only the plan made here, never one the request arrived with.
      { ...req, force: true, approvalCarry },
      staged,
      confirmedContent
    );

    // 4. If the updated package is the currently-applied Shape, re-apply it so
    //    the app picks up the new version's extensions, schedules, and
    //    chrome — the suppressed uninstall kept `ui.shapes.active` pointing
    //    here, but only `applyShape` actually activates a manifest.
    //    `installResult.type === 'shape'` guards the cross-type same-name edge
    //    (a plugin named after the active Shape must not trigger a re-apply).
    //    Best-effort: the update itself already succeeded, so a re-apply
    //    failure is logged and the user re-applies from the switcher.
    if (wasActiveShape && installResult.type === 'shape' && this.deps.shapeUpdateHooks) {
      try {
        await this.deps.shapeUpdateHooks.reapplyShape(resolved.packageName);
        this.deps.logger.info(
          `[marketplace/update] Re-applied active Shape "${resolved.packageName}" after update`
        );
      } catch (err) {
        this.deps.logger.warn(
          `[marketplace/update] Failed to re-apply active Shape "${resolved.packageName}" after update (the update itself succeeded — re-apply it from the Shape switcher): ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    return installResult;
  }
}
