/**
 * Install a staged package: the conflict and disclosure gates, the dispatch to
 * the type-specific flow, what the install records about itself, and the one
 * telemetry event per terminal state.
 *
 * @module services/marketplace/installer/install-dispatch
 */
import path from 'node:path';
import type { MarketplacePackageManifest, PackageType } from '@dorkos/marketplace';
import type { ResolvedPackageSource } from '../package-resolver.js';
import { rebuildInstalledFiles } from '../lib/records/legacy-record.js';
import type { InstalledFiles } from '../lib/records/installed-files.js';
import { reportInstallEvent } from '../telemetry/telemetry-hook.js';
import { buildInstallEvent } from '../telemetry/install-event.js';
import { materializePackageSchedules } from '../lib/schedules/materialize-schedules.js';
import {
  describeDisclosedEffects,
  disclosedEffectsOf,
  sameDisclosedEffects,
} from '../preview/disclosed-effects.js';
import type { InstallRequest, InstallResult } from '../types.js';
import { ConflictError, DisclosureChangedError } from './errors.js';
import type { InstallerDeps } from './marketplace-installer.js';
import {
  recordableContentHash,
  recordSourceOf,
  type OwnerConfirmedInstallContent,
} from './metadata.js';
import { assertInstallable, type PackageStager, type StagedPackage } from './staging.js';
import { keepLandedVersion } from '../previous/keep-on-install.js';
import { INSTALL_ROOT_DIR_BY_TYPE, projectScopeRoot } from '../lib/install-roots.js';
import { DevLinkError, packageIsDevLinked } from '../dev-links/errors.js';
import { devLinkInSlot } from '../dev-links/registry.js';
import { withInstallTargetLock } from '../transaction.js';
import { anchorInstalledRecord } from '../lib/records/record-anchors.js';
import type { PackageContentFile } from '../lib/content-hash.js';
import { captureHomeSkillFiles } from '../lib/home-skill-receipt.js';
import { recordLandedInstall } from './record-landed-install.js';

/** Runs an install of a staged package, on the installer's dependencies. */
export class InstallDispatcher {
  constructor(
    private readonly deps: InstallerDeps,
    private readonly stager: PackageStager
  ) {}

  /**
   * {@link MarketplaceInstaller.install}, optionally from a package an update already resolved,
   * staged and checked, so the install writes exactly what was checked instead
   * of resolving a second time (DOR-2195).
   *
   * @param req - The install request.
   * @param prestaged - The update's own resolve and stage, when there is one.
   * @param confirmedContent - A preview hash bound to an owner's confirmation, when present.
   * @returns The populated {@link InstallResult}.
   * @internal
   */
  async installStaged(
    req: InstallRequest,
    prestaged?: StagedPackage,
    confirmedContent?: OwnerConfirmedInstallContent
  ): Promise<InstallResult> {
    const startTime = Date.now();
    let resolved: ResolvedPackageSource | null = null;
    let packageType: PackageType | null = null;

    try {
      const staged = prestaged ?? (await this.stager.resolveAndValidate(req));
      resolved = staged.resolved;
      packageType = staged.manifest.type;
      // The type decides where a package lands and whether an agent's install
      // was carded, so a source that served one type to the preview and
      // another to this fetch is refused before anything is written (DOR-2325).
      if (req.approvedPackageType !== undefined && req.approvedPackageType !== packageType) {
        throw new DisclosureChangedError(
          `a ${req.approvedPackageType} package`,
          `a ${packageType} package`
        );
      }

      // A dev link in the slot this would land in (DOR-2696): installing
      // would replace the link, and the person's folder behind it, without
      // the explicit switch. Unlink is the way back to an installed copy.
      // Checked early, so a refusal comes before any preview work, and again
      // under the slot's lock just before the flow writes (below).
      const devLinkSlot =
        INSTALL_ROOT_DIR_BY_TYPE[packageType] === 'plugins'
          ? req.projectPath
            ? path.join(projectScopeRoot(req.projectPath), 'plugins', staged.manifest.name)
            : path.join(this.deps.dorkHome, 'plugins', staged.manifest.name)
          : null;
      if (devLinkSlot) await this.refuseDevLinkedSlot(devLinkSlot, staged.manifest.name);

      // Refusals that depend only on the package's content: a schedule that
      // could never run, an unparseable SKILL.md. Checked before any flow
      // touches disk, so the answer is one clear sentence (see the helper).
      await assertInstallable(staged, this.deps.dorkosVersion);

      const preview = await this.deps.previewBuilder.build(staged.packagePath, staged.manifest, {
        projectPath: req.projectPath,
      });

      // The last window (DOR-647). This preview is a SECOND resolve of the
      // package: the approval bound what the first one disclosed, so a source that
      // served one thing while a person read the card and another while the
      // install runs would slip through everything upstream. Free to check — the
      // preview above is built for the conflict gate anyway — and this is the last
      // moment at which refusing still means nothing has been written.
      //
      // Only when the caller actually carries an approval. The CLI and the
      // cockpit's `act`-tier route resolve once and install from what they
      // resolved, so there is no earlier disclosure to be inconsistent with, and
      // inventing one would refuse installs nobody ever approved anything about.
      if (req.approvedDisclosure !== undefined) {
        const resolvedDisclosure = disclosedEffectsOf(preview);
        if (!sameDisclosedEffects(req.approvedDisclosure, resolvedDisclosure)) {
          throw new DisclosureChangedError(
            describeDisclosedEffects(req.approvedDisclosure),
            describeDisclosedEffects(resolvedDisclosure)
          );
        }
      }

      if (!req.force && preview.conflicts.some((c) => c.level === 'error')) {
        throw new ConflictError(preview.conflicts);
      }

      // The package exactly as it came through the channel, hashed BEFORE the
      // flow copies it, npm writes into the copy and `prepareStaged` injects
      // skillRef schedules (neither of which the preview does): what a person's
      // approval of a global package binds, the same hash the preview showed
      // (DOR-2306).
      const publisherFiles =
        confirmedContent && req.projectPath !== undefined && packageType === 'plugin'
          ? new Map<string, PackageContentFile>()
          : undefined;
      const shippedHash = await recordableContentHash(
        staged.packagePath,
        publisherFiles && ((file) => publisherFiles.set(file.path, file))
      );
      // Held to the files its preview fetched, whatever the type (DOR-2325):
      // nothing is written when the source served something else since. A
      // copy that cannot be hashed is refused too.
      if (
        req.approvedContentHash !== undefined &&
        shippedHash.contentHash !== req.approvedContentHash
      ) {
        throw new DisclosureChangedError('the files you were shown', 'different files');
      }
      // A person's install: the package their confirmation was asked about (DOR-4978).
      if (req.stillAsHeld && !req.stillAsHeld(shippedHash.contentHash, packageType)) {
        throw new DisclosureChangedError('the files you confirmed', 'different files');
      }
      // A `skillRef` schedule is written into the package's own SKILL.md in the
      // staged tree, before the installed-files record is computed, so the
      // record holds the file as installed: an untouched update then reports
      // nothing and an uninstall removes it (DOR-2318). Warnings wait for the
      // result, and a rolled-back install says nothing.
      const stagedScheduleWarnings: string[] = [];
      let recorded: InstalledFiles | undefined;
      const approvedSkills =
        publisherFiles &&
        confirmedContent &&
        shippedHash.contentHash === confirmedContent.contentHash
          ? {
              contentHash: shippedHash.contentHash,
              skills: await captureHomeSkillFiles(
                staged.packagePath,
                publisherFiles,
                staged.manifest.userEditable ?? []
              ),
            }
          : undefined;
      const flowRequest: InstallRequest = {
        ...req,
        ownership: {
          prepareStaged: async (stagingDir: string) => {
            const injected = await materializePackageSchedules({
              manifest: staged.manifest,
              installPath: stagingDir,
              forms: 'skillRef',
              dorkHome: this.deps.dorkHome,
              projectPath: req.projectPath,
              logger: this.deps.logger,
            });
            stagedScheduleWarnings.splice(0, Infinity, ...injected.warnings);
          },
          rebuildLegacy: (liveRoot: string, stagedTree: string) =>
            rebuildInstalledFiles(
              liveRoot,
              { fetcher: this.deps.fetcher, logger: this.deps.logger },
              stagedTree
            ),
          ...req.ownership,
          onRecorded: (record: InstalledFiles) => {
            recorded = record;
          },
          ...(recordSourceOf(staged.sourceKey, resolved) && {
            source: recordSourceOf(staged.sourceKey, resolved),
          }),
        },
      };
      // The flow's own transaction takes the same per-slot lock and runs
      // inline under this hold (the lock is re-entrant), so a dev link made
      // while this install staged and previewed is refused here rather than
      // moved aside and deleted by the transaction.
      const record = (result: InstallResult) =>
        recordLandedInstall({
          dorkHome: this.deps.dorkHome,
          logger: this.deps.logger,
          projectPath: req.projectPath,
          staged,
          result,
          shippedHash,
          stagedScheduleWarnings,
          approvedSkills,
        });
      const recordUnderSlotLock = devLinkSlot !== null && req.projectPath !== undefined;
      // The record the transaction staged is the one DorkOS stands behind
      // (DOR-4015), anchored before anything else is written about the install.
      // A failure only leaves it unanchored, which a reader treats as no
      // record: the install itself has landed.
      const runFlow = async () => {
        const landed = await this.dispatchFlow(staged.packagePath, staged.manifest, flowRequest);
        const stagedRecord = recorded;
        if (stagedRecord) {
          // Under the slot's lock, so two installs of one slot anchor in order.
          await withInstallTargetLock(landed.installPath, () =>
            anchorInstalledRecord(this.deps.dorkHome, landed.installPath, stagedRecord)
          ).catch((err) =>
            this.deps.logger.warn('[marketplace-installer] could not anchor the install record', {
              installPath: landed.installPath,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        }
        return landed;
      };
      const result = devLinkSlot
        ? await withInstallTargetLock(devLinkSlot, async () => {
            await this.refuseDevLinkedSlot(devLinkSlot, staged.manifest.name);
            const landed = await runFlow();
            if (recordUnderSlotLock) await record(landed);
            return landed;
          })
        : await runFlow();
      if (!recordUnderSlotLock) await record(result);
      // What undo can go back to (DOR-4852): never fails the install.
      await keepLandedVersion({
        dorkHome: this.deps.dorkHome,
        logger: this.deps.logger,
        ...(req.approvedContentHash !== undefined && {
          approvedContentHash: req.approvedContentHash,
        }),
        staged,
        result,
        replacing: prestaged !== undefined,
      });

      // The sidecar and the project record above are what prove where a
      // plugin's extensions came from (spec `flow-multiproject` §9.1), and both
      // land after the plugin flow enabled them. Re-scan so a newer copy of an
      // extension from an approved source takes over; it runs in the
      // background, after this install answers.
      if (result.type === 'plugin') this.deps.pluginFlow.refreshExtensionCopies();

      await this.reportTerminalOutcome({
        resolved,
        packageType: staged.manifest.type,
        requestedMarketplace: req.marketplace,
        outcome: 'success',
        startTime,
      });

      return result;
    } catch (err) {
      // Nothing was attempted against a dev link: no install event for it.
      if (err instanceof DevLinkError) throw err;
      await this.reportTerminalOutcome({
        resolved,
        packageType,
        requestedMarketplace: req.marketplace,
        outcome: 'failure',
        startTime,
        errorCode: err instanceof Error ? err.name : 'UnknownError',
      });
      throw err;
    }
  }

  /**
   * Refuse when a dev link holds the slot an install would land in.
   *
   * @param slot - The install target.
   * @param name - The package name, for the refusal.
   * @internal
   */
  private async refuseDevLinkedSlot(slot: string, name: string): Promise<void> {
    if (await devLinkInSlot(this.deps.dorkHome, slot)) throw packageIsDevLinked(name);
  }

  /**
   * Dispatch to the type-specific flow. The discriminated union on
   * `manifest.type` gives us exhaustive routing that would fail to compile
   * if a new package type is added without updating the installer.
   *
   * @internal
   */
  private async dispatchFlow(
    packagePath: string,
    manifest: MarketplacePackageManifest,
    req: InstallRequest
  ): Promise<InstallResult> {
    switch (manifest.type) {
      case 'plugin':
        return this.deps.pluginFlow.install(packagePath, manifest, req);
      case 'agent':
        return this.deps.agentFlow.install(packagePath, manifest, req);
      case 'skill-pack':
        return this.deps.skillPackFlow.install(packagePath, manifest, req);
      case 'adapter':
        return this.deps.adapterFlow.install(packagePath, manifest, req);
      case 'shape':
        return this.deps.shapeFlow.install(packagePath, manifest, req);
      default: {
        // Exhaustiveness guard: a sixth package type added to the schema
        // without a dispatch case here fails to compile (the `never`
        // assignment), and — belt and braces — throws at runtime rather than
        // silently no-op'ing if one ever reaches this arm untyped.
        const _exhaustive: never = manifest;
        throw new Error(
          `Unsupported package type '${(_exhaustive as { type?: string }).type ?? 'unknown'}'`
        );
      }
    }
  }

  /**
   * Emit a single {@link reportInstallEvent} call describing the terminal
   * state of the pipeline. Called once per `install()` invocation from both
   * the success and failure paths. The requested name never reaches it: see
   * {@link buildInstallEvent}.
   *
   * @internal
   */
  private async reportTerminalOutcome(params: {
    resolved: ResolvedPackageSource | null;
    packageType: PackageType | null;
    requestedMarketplace?: string;
    outcome: 'success' | 'failure' | 'cancelled';
    startTime: number;
    errorCode?: string;
  }): Promise<void> {
    const durationMs = Date.now() - params.startTime;
    // Once resolved, the event names the marketplace the resolver found. Before
    // that, the requested marketplace is free text: forward it only when it
    // names one this install has configured.
    const configuredMarketplace =
      params.resolved === null && params.requestedMarketplace !== undefined
        ? await this.configuredMarketplace(params.requestedMarketplace)
        : undefined;
    await reportInstallEvent(
      buildInstallEvent({
        resolved: params.resolved,
        packageType: params.packageType,
        configuredMarketplace,
        outcome: params.outcome,
        durationMs,
        errorCode: params.errorCode,
      })
    );
  }

  /**
   * `name` and its address when it is a configured marketplace, else
   * `undefined`. A lookup that fails counts as not configured, so telemetry can
   * never fail the install.
   *
   * @param name - The marketplace the request named.
   * @internal
   */
  private async configuredMarketplace(
    name: string
  ): Promise<{ name: string; address: string } | undefined> {
    try {
      const address = await this.deps.resolver.configuredMarketplaceAddress(name);
      return address === undefined ? undefined : { name, address };
    } catch {
      return undefined;
    }
  }
}
