/**
 * Marketplace installer orchestrator.
 *
 * The single entry point for every marketplace install path — CLI,
 * HTTP, and the update flow, whose checks call `resolveLatest` and whose
 * applies call `update`. Ties together the resolver,
 * fetcher, validator, permission preview builder, conflict detector, and
 * the four type-specific install flows. Emits exactly one telemetry event
 * per terminal state via {@link reportInstallEvent}.
 *
 * ```
 * MarketplaceInstaller
 *   1. Resolve package source (marketplace name → git URL)
 *   2. Cache check / clone via template-downloader
 *   3. Validate package via @dorkos/marketplace/package-validator
 *   4. Build PermissionPreview
 *   5. Confirm with user (CLI) / return preview (HTTP)
 *   6. Stage installation via the type-specific flow
 *   7. Detect conflicts
 *   8. Activate (atomic rename, register, notify)
 *   9. Cleanup or rollback
 * ```
 *
 * The steps live beside it: `staging.ts` (resolve, fetch, validate),
 * `install-dispatch.ts` (gates, flow dispatch, telemetry), `update.ts` (the
 * update round trip), `metadata.ts` (what an install records) and
 * `errors.ts`.
 *
 * All collaborators are injected — the installer performs no disk or
 * network I/O of its own, which keeps it trivially unit-testable.
 *
 * @module services/marketplace/installer/marketplace-installer
 */
import { isRealCommitSha, type MarketplacePackageManifest } from '@dorkos/marketplace';
import { validatePackage } from '@dorkos/marketplace/package-validator';
import type { Logger } from '@dorkos/shared/logger';
import type { PackageFetcher } from '../package-fetcher.js';
import type { PackageResolver } from '../package-resolver.js';
import type { PermissionPreviewBuilder } from '../preview/permission-preview.js';
import type { AdapterInstallFlow } from '../flows/install-adapter.js';
import type { AgentInstallFlow } from '../flows/install-agent.js';
import type { PluginInstallFlow } from '../flows/install-plugin.js';
import type { ShapeInstallFlow } from '../flows/install-shape.js';
import type { SkillPackInstallFlow } from '../flows/install-skill-pack.js';
import type { UninstallFlow } from '../flows/uninstall/uninstall.js';
import { readInstallMetadata } from '../installed-metadata.js';
import { recordPackageChange, type PackageVersionFacts } from '../lib/record-package-change.js';
import { locateInstallRoot } from '../lib/locate-install.js';
import { assertRunsOnThisDorkos, needsNewerDorkos } from '../lib/dorkos-compat.js';
import {
  resolvedFromSourceKey,
  matchesRecordedKey,
  sourceKeyOfFetchable,
} from '../lib/source-provenance.js';
import { withInstallTargetLock } from '../transaction.js';
import type {
  InstallRequest,
  InstallResult,
  LatestResolution,
  PermissionPreview,
  ResolveLatestOptions,
} from '../types.js';
import { InstallDispatcher } from './install-dispatch.js';
import type { OwnerConfirmedInstallContent } from './metadata.js';
import { buildResolverInput, PackageStager } from './staging.js';
import { InstallUpdater } from './update.js';
import { isDeepStrictEqual } from 'node:util';
import { DisclosureChangedError } from './errors.js';
import { keptPreviousVersion, RevertRefusedError } from '../previous/revert-checks.js';
import { keptVersionIsWhole, readKeptVersion } from '../previous/kept-version.js';

/**
 * Active-Shape hooks the installer's {@link MarketplaceInstaller.update} path
 * uses so updating the currently-applied Shape survives the uninstall →
 * reinstall round trip: the pointer is read before the uninstall (which runs
 * with Shape deactivation suppressed — an update is a replace, not a removal)
 * and the Shape is re-applied after the fresh version lands so its extensions,
 * schedules, and chrome reflect the new manifest. Optional: Shape-unaware
 * callers (and most tests) omit it, in which case an active-Shape update
 * leaves the pointer intact but skips the re-apply.
 */
export interface ShapeUpdateHooks {
  /** The currently-active Shape name (`ui.shapes.active`), or `null`. */
  getActiveShapeName(): string | null;
  /**
   * Re-apply an installed Shape (the same idempotent `applyShape` service the
   * `POST /api/shapes/:name/applications` route runs). The result is not surfaced to
   * the update caller; failures are logged, never thrown.
   *
   * @param name - The installed Shape name to re-apply.
   */
  reapplyShape(name: string): Promise<unknown>;
}

/**
 * Constructor dependencies for {@link MarketplaceInstaller}. Every
 * collaborator is injected so the orchestrator is fully testable without
 * touching disk, the network, or the transaction engine.
 */
export interface InstallerDeps {
  /** Resolved DorkOS data directory (see `.claude/rules/dork-home.md`). */
  dorkHome: string;
  /** Resolves user-supplied identifiers into concrete package sources. */
  resolver: PackageResolver;
  /** Fetches git-backed packages into the content-addressable cache. */
  fetcher: PackageFetcher;
  /** Builds the {@link PermissionPreview} shown to the user before install. */
  previewBuilder: PermissionPreviewBuilder;
  /** Flow for `type: 'plugin'` packages. */
  pluginFlow: PluginInstallFlow;
  /** Flow for `type: 'agent'` packages. */
  agentFlow: AgentInstallFlow;
  /** Flow for `type: 'skill-pack'` packages. */
  skillPackFlow: SkillPackInstallFlow;
  /** Flow for `type: 'adapter'` packages. */
  adapterFlow: AdapterInstallFlow;
  /** Flow for `type: 'shape'` packages. */
  shapeFlow: ShapeInstallFlow;
  /** Flow for uninstalling packages — wired here for HTTP route symmetry. */
  uninstallFlow: UninstallFlow;
  /** Active-Shape hooks for the update path; omit in Shape-unaware contexts. */
  shapeUpdateHooks?: ShapeUpdateHooks;
  /** Structured logger for diagnostic output. */
  logger: Logger;
  /**
   * The running DorkOS version that a package's `minDorkosVersion` is checked
   * against (DOR-4254); `undefined` skips the check. Startup passes
   * `runningDorkosVersion()`, which is `undefined` for a development build.
   */
  dorkosVersion?: string;
}

/**
 * The public surface exposed to anything that needs to invoke installs via
 * the orchestrator — forward-declared here so the update flow (spec task
 * 4.6) can depend on just the interface without creating a circular import
 * on the concrete {@link MarketplaceInstaller} class.
 */
export interface InstallerLike {
  preview(req: InstallRequest, opts?: PreviewOptions): Promise<PreviewResult>;
  install(
    req: InstallRequest,
    confirmedContent?: OwnerConfirmedInstallContent
  ): Promise<InstallResult>;
  update(
    req: InstallRequest,
    confirmedContent?: OwnerConfirmedInstallContent
  ): Promise<InstallResult>;
  resolveLatest(req: InstallRequest, opts: ResolveLatestOptions): Promise<LatestResolution>;
  /** What an undo of the installation's last approved update would put back (DOR-4852). */
  previewRevert(req: InstallRequest): Promise<RevertPreview>;
  /** Undo the installation's last approved update, held to its card (DOR-4852). */
  revert(req: InstallRequest): Promise<InstallResult>;
}

/** What an undo would put back, for its card (DOR-4852). */
export interface RevertPreview {
  /** The earlier version it would reinstall. */
  version: string;
  /** Its kept files' content hash: what the card binds. */
  contentHash: string;
  /** What the earlier version runs and reaches. */
  preview: PermissionPreview;
}

/** Options for {@link MarketplaceInstaller.preview}. */
export interface PreviewOptions {
  /**
   * Describe the package for its detail page rather than ready an install:
   * one this DorkOS is too old to run is still described, so its page opens
   * with its README and version. Every install path omits it (DOR-4254).
   */
  describeOnly?: boolean;
}

/** The tuple returned by {@link MarketplaceInstaller.preview}. */
export interface PreviewResult {
  preview: PermissionPreview;
  manifest: MarketplacePackageManifest;
  packagePath: string;
}

/**
 * Record an install or update that committed, in the audit log, with the
 * version and commit either side.
 *
 * @param kind - Which it was.
 * @param req - What was asked for, for the source and project.
 * @param result - What landed.
 * @param logger - Where a record that cannot be written is reported.
 * @param before - What the package's sidecar said before an update.
 */
async function recordInstalled(
  kind: 'installed' | 'updated' | 'reverted',
  req: InstallRequest,
  result: InstallResult,
  logger: Pick<Logger, 'warn'>,
  before?: PackageVersionFacts | null
): Promise<void> {
  // The install already committed: recording it must never turn that into a
  // failure the caller sees. A record that cannot be written is logged instead.
  try {
    await recordInstalledUnguarded(kind, req, result, before);
  } catch (err) {
    logger.warn('[marketplace] could not record an install in the audit log', {
      packageName: result.packageName,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** {@link recordInstalled}'s body, which may throw. */
async function recordInstalledUnguarded(
  kind: 'installed' | 'updated' | 'reverted',
  req: InstallRequest,
  result: InstallResult,
  before?: PackageVersionFacts | null
): Promise<void> {
  const source = req.source ?? req.marketplace;
  const landed = await readInstallMetadata(result.installPath);
  recordPackageChange({
    kind,
    name: result.packageName,
    ...(source ? { source } : {}),
    ...(req.projectPath ? { projectPath: req.projectPath } : {}),
    ...(before ? { before } : {}),
    after: {
      version: result.version,
      ...(landed?.commitSha ? { commitSha: landed.commitSha } : {}),
      ...(landed?.contentHash ? { contentHash: landed.contentHash } : {}),
    },
  });
}

/** The version facts in a package's sidecar, or `null` when there is none. */
async function versionFactsAt(installRoot: string): Promise<PackageVersionFacts | null> {
  const metadata = await readInstallMetadata(installRoot);
  return metadata
    ? {
        ...(metadata.version ? { version: metadata.version } : {}),
        ...(metadata.commitSha ? { commitSha: metadata.commitSha } : {}),
        ...(metadata.contentHash ? { contentHash: metadata.contentHash } : {}),
      }
    : null;
}

/**
 * Top-level orchestrator for marketplace installs. One instance is
 * constructed per server runtime and shared across every install path
 * (CLI, HTTP routes, and — via {@link InstallerLike} — the update flow).
 */
export class MarketplaceInstaller implements InstallerLike {
  private readonly stager: PackageStager;
  private readonly dispatcher: InstallDispatcher;
  private readonly updater: InstallUpdater;

  constructor(private readonly deps: InstallerDeps) {
    this.stager = new PackageStager(deps);
    this.dispatcher = new InstallDispatcher(deps, this.stager);
    this.updater = new InstallUpdater(deps, this.stager, this.dispatcher);
  }

  /**
   * Build a {@link PermissionPreview} for a package without installing it.
   *
   * Exposed as a separate method so the HTTP `POST /api/marketplace/
   * packages/:name/previews` endpoint and the CLI confirmation prompt share
   * the exact same resolve → fetch → validate → preview pipeline that
   * {@link install} uses.
   *
   * @param req - The install request to preview (never dispatched to a flow).
   * @param opts - `describeOnly` for a detail page, which skips the DorkOS version refusal.
   * @returns The permission preview, the parsed manifest, and the staged package path.
   * @throws {InvalidPackageError} If the staged package fails validation, or
   *   needs a newer DorkOS than this one.
   */
  async preview(req: InstallRequest, opts: PreviewOptions = {}): Promise<PreviewResult> {
    const { manifest, packagePath } = await this.stager.resolveAndValidate(req);
    // A package this DorkOS can't run is refused here too, so every surface
    // stops before an Install button, a confirm step or an approval card.
    // Only a detail page's description skips it (DOR-4254).
    if (!opts.describeOnly) assertRunsOnThisDorkos(manifest, this.deps.dorkosVersion);
    const preview = await this.deps.previewBuilder.build(packagePath, manifest, {
      projectPath: req.projectPath,
    });
    return { preview, manifest, packagePath };
  }

  /**
   * Install a marketplace package, dispatching to the type-specific flow.
   *
   * Emits exactly one {@link reportInstallEvent} call per terminal state
   * (success, validation failure, conflict gate, or flow failure). The
   * telemetry hook swallows reporter errors, so it is safe to `await` it
   * in the error path without masking the original throw.
   *
   * @param req - The resolved install request.
   * @param confirmedContent - An optional preview hash from the owner-confirmed continuation.
   * @returns The populated {@link InstallResult} from the chosen flow.
   * @throws {InvalidPackageError} When validation fails.
   * @throws {ConflictError} When error-level conflicts are present and `req.force` is false.
   */
  async install(
    req: InstallRequest,
    confirmedContent?: OwnerConfirmedInstallContent
  ): Promise<InstallResult> {
    const result = await this.dispatcher.installStaged(req, undefined, confirmedContent);
    if (result.ok) await recordInstalled('installed', req, result, this.deps.logger);
    return result;
  }

  /**
   * Update an installed package: uninstall it as the first half of a replace,
   * then install the new version (ADR-0233, amended by ADR 260923-163513).
   *
   * The uninstall half runs the package's teardown (its extensions turned off
   * and their run approvals forgotten, DOR-516; its adapter entry; its
   * generated schedules) and moves only the package's own files out, in
   * place. The install half's transaction then carries every file the person
   * or their agent added or changed into the new version, and reports what it
   * did with any shipped file the person had edited.
   *
   * Resolves the request through the same {@link PackageResolver} the
   * install path uses so the uninstall lookup keys off the canonical
   * package name (the manifest's `name` field), not whatever raw
   * identifier the caller passed in. This lets `update()` accept the
   * same input shapes as `install()` — bare names, marketplace
   * shortcuts, github shorthand, and local paths — without putting
   * format-parsing logic in two places.
   *
   * The whole round trip runs inside one {@link withInstallTargetLock} on the
   * install root (DOR-1722). Both halves take that lock for themselves — it is
   * re-entrant within an async context, so they run inline under this hold —
   * and holding it across them is what closes the gap between them: an install
   * that landed there used to be deleted, without a backup and without an
   * error, by the by-hand removal of the data-only install root in step 3.
   * Locating the root is the one step outside the lock, because the path to
   * lock is not known until it has run; the residue is the same narrow, loud
   * one the uninstall flow documents (a package removed between the probe and
   * the lock is reported as not installed rather than destroying anything).
   *
   * @param req - The install request to apply as an update.
   * @param confirmedContent - The content identity carried from an explicit owner confirmation.
   * @returns The {@link InstallResult} from the post-uninstall reinstall.
   */
  async update(
    req: InstallRequest,
    confirmedContent?: OwnerConfirmedInstallContent
  ): Promise<InstallResult> {
    // 1. Resolve so the uninstall lookup keys off the canonical package
    //    name, not whatever raw identifier the caller passed.
    const resolved = await this.deps.resolver.resolve(buildResolverInput(req));

    const installRoot = await locateInstallRoot({
      dorkHome: this.deps.dorkHome,
      name: resolved.packageName,
      projectPath: req.projectPath,
      installRoot: req.installRoot,
    });
    // Nothing of that name is installed: there is no target to serialise on,
    // and the uninstall half below raises the canonical
    // `PackageNotInstalledError` for the caller.
    const before = installRoot === null ? null : await versionFactsAt(installRoot);
    let result: InstallResult;
    try {
      result =
        installRoot === null
          ? await this.updater.applyUpdate(req, resolved, confirmedContent)
          : await withInstallTargetLock(installRoot, () =>
              this.updater.applyUpdate(req, resolved, confirmedContent)
            );
    } catch (err) {
      // The removal half can succeed and the install half fail. Record either
      // way, and say which: a package must never disappear without a trace.
      if (installRoot !== null) {
        const after = await versionFactsAt(installRoot);
        recordPackageChange({
          kind: 'update_failed',
          name: resolved.packageName,
          ...(req.projectPath ? { projectPath: req.projectPath } : {}),
          before,
          removed: before !== null && after === null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }
    if (result.ok) await recordInstalled('updated', req, result, this.deps.logger, before);
    return result;
  }

  /**
   * What an undo of the installation's last approved update would put back,
   * read from its kept files, for the undo's card. Changes nothing, and never
   * looks the package up again: the kept version carries its own source.
   *
   * @param req - The package's name and where it is installed (`installRoot`).
   * @returns The earlier version, its content hash and its preview.
   * @throws {RevertRefusedError} When there is nothing whole to go back to.
   */
  async previewRevert(req: InstallRequest): Promise<RevertPreview> {
    const installRoot = await locateInstallRoot({
      dorkHome: this.deps.dorkHome,
      name: req.name,
      projectPath: req.projectPath,
      installRoot: req.installRoot,
    });
    if (installRoot === null) throw new RevertRefusedError(req.name, 'it is not installed');
    const kept = await readKeptVersion(this.deps.dorkHome, installRoot, 'previous');
    if (!kept || kept.facts.name !== req.name || !(await keptVersionIsWhole(kept))) {
      throw new RevertRefusedError(req.name, 'there is no earlier version to go back to');
    }
    const staged = await this.stager.stageKept(kept);
    const preview = await this.deps.previewBuilder.build(staged.packagePath, staged.manifest, {
      projectPath: req.projectPath,
    });
    return { version: kept.facts.version, contentHash: kept.facts.contentHash, preview };
  }

  /**
   * Undo an approved update (DOR-4852): reinstall the version it replaced,
   * from the bytes kept when that version was approved, as an update on them,
   * under the source it was first installed from. Under the install root's
   * lock it reads the kept version again, refuses unless it is the one the
   * card bound (`req.approvedContentHash`) and its files still hash to it,
   * then runs the update path, which re-hashes them a last time before
   * anything is removed. A refusal changes nothing and is audited as
   * `revert_refused`; a failure after the old version was removed is audited
   * as `update_failed`, as an update's is.
   *
   * @param req - The package's name, where it is installed, and the content
   *   hash the undo's card bound.
   * @returns The {@link InstallResult} of the reinstall.
   * @throws {RevertRefusedError} When there is nothing to undo, or the kept
   *   version is not the one the card showed.
   */
  async revert(req: InstallRequest): Promise<InstallResult> {
    const installRoot = await locateInstallRoot({
      dorkHome: this.deps.dorkHome,
      name: req.name,
      projectPath: req.projectPath,
      installRoot: req.installRoot,
    });
    const refuse = (reason: string): never => {
      recordPackageChange({
        kind: 'revert_refused',
        name: req.name,
        ...(req.projectPath ? { projectPath: req.projectPath } : {}),
        ...(req.approvedContentHash ? { contentHash: req.approvedContentHash } : {}),
        reason,
      });
      throw new RevertRefusedError(req.name, reason);
    };
    if (installRoot === null) return refuse('it is not installed');
    return withInstallTargetLock(installRoot, async () => {
      const kept = await keptPreviousVersion(this.deps.dorkHome, installRoot, req, refuse);
      const staged = await this.stager.stageKept(kept);
      const before = await versionFactsAt(installRoot);
      let result: InstallResult;
      try {
        result = await this.updater.applyUpdate(req, staged.resolved, undefined, staged);
      } catch (err) {
        const after = await versionFactsAt(installRoot);
        // A last check refused before anything was removed: nothing changed.
        if (err instanceof DisclosureChangedError && isDeepStrictEqual(before, after)) {
          return refuse('the earlier version no longer matches what you approved');
        }
        recordPackageChange({
          kind: 'update_failed',
          name: req.name,
          ...(req.projectPath ? { projectPath: req.projectPath } : {}),
          before,
          removed: before !== null && after === null,
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
      if (result.ok) await recordInstalled('reverted', req, result, this.deps.logger, before);
      return result;
    });
  }

  /**
   * Work out what installing a package right now would give, for the update
   * check, without installing anything.
   *
   * Reuses the install pipeline — resolve, stage into the SHA-keyed cache,
   * validate — so the answer is what an install would actually get, and adds
   * one short-circuit: when the source ({@link SourceKey}), the marketplace
   * entry's version and the source's current commit all equal what the install
   * recorded, the package is `unchanged` and nothing is staged or cloned. All
   * three are needed: an entry can be re-pointed or re-versioned in the index
   * while the package's own repository does not move. A sidecar with no
   * recorded key never short-circuits.
   *
   * A staged tree that fails validation (including `VERSION_MISMATCH`) is
   * `unresolved`: a version DorkOS would refuse to install is never offered.
   * One that needs a newer DorkOS than this one is `resolved` with
   * `needsNewerDorkos`, so the check can say what it would take (DOR-4254).
   * A `file://` source has no key and no commit, so it is always staged in
   * place and validated, which costs nothing remote.
   *
   * Never throws. Any resolver, fetch or staging error — a refused address
   * included (DOR-1799) — becomes `unresolved` with its message, so one bad
   * package cannot sink a check of many. Runs no package code: stage and
   * validate only, exactly as {@link preview} does.
   *
   * @param req - `marketplace` names the source the update flow matched; a
   *   direct install passes `source` instead.
   * @param opts - What the install recorded, and how to look up a commit.
   * @returns What an install would resolve to now.
   */
  async resolveLatest(req: InstallRequest, opts: ResolveLatestOptions): Promise<LatestResolution> {
    try {
      const recordedKey = opts.installed.sourceKey;
      const resolved =
        req.source && !req.marketplace && recordedKey
          ? resolvedFromSourceKey(req.name, recordedKey)
          : await this.deps.resolver.resolve(buildResolverInput(req));

      const key =
        resolved.kind !== 'local' && resolved.pluginSource !== undefined
          ? sourceKeyOfFetchable(this.stager.buildFetchableSource(resolved))
          : undefined;

      if (
        key &&
        recordedKey &&
        matchesRecordedKey(key, recordedKey) &&
        resolved.entryVersion === opts.installed.entryVersion &&
        isRealCommitSha(opts.installed.commitSha)
      ) {
        // A failed lookup (a placeholder, never equal) falls through: staging
        // looks once more and its error says why (an outage costs one more ls-remote).
        const current = await opts.commitLookup(key.cloneUrl, key.ref);
        if (current === opts.installed.commitSha) return { kind: 'unchanged' };
      }

      const staged = await this.stager.stagePackage(resolved, req);
      const validation = await validatePackage(staged.path, {
        localSource: resolved.kind === 'local',
      });
      if (!validation.ok) {
        const errors = validation.issues.filter((i) => i.level === 'error').map((i) => i.message);
        return {
          kind: 'unresolved',
          reason: `the new version can't be installed: ${errors.join('; ')}`,
        };
      }
      const needs = validation.manifest
        ? needsNewerDorkos(validation.manifest, this.deps.dorkosVersion)
        : undefined;
      return {
        kind: 'resolved',
        declaredVersion: validation.declaredVersion,
        entryVersion: resolved.entryVersion,
        // Staging's commit, not the lookup's: a push that lands between the
        // two is reported as what an install would actually fetch.
        commitSha: staged.commitSha,
        sourceKey: staged.sourceKey,
        ...(needs && { needsNewerDorkos: needs }),
      };
    } catch (err) {
      return { kind: 'unresolved', reason: err instanceof Error ? err.message : String(err) };
    }
  }
}
