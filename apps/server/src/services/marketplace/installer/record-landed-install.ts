/** Record the landed package, its schedule paths and any publisher-owned Home skill evidence. */
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from '@dorkos/shared/logger';
import { resolvePackageVersion } from '@dorkos/marketplace';
import { writeInstallMetadata } from '../installed-metadata.js';
import { materializePackageSchedules } from '../lib/schedules/materialize-schedules.js';
import { recordableDependencyWarnings } from '../lib/npm-audit.js';
import { recordProjectInstall } from '../lib/project-install-index.js';
import { deriveSourceProvenance } from '../lib/source-provenance.js';
import { trustedSourceOfInstall } from '../lib/trusted-source.js';
import { projectScopeRoot } from '../lib/install-roots.js';
import { verifyLandedHomeSkillFiles, type HomeSkillReceipt } from '../lib/home-skill-receipt.js';
import type { InstallResult } from '../types.js';
import type { StagedPackage } from './staging.js';

interface ApprovedSkills {
  contentHash: string;
  skills: HomeSkillReceipt['skills'];
}

async function receiptForSlot(
  projectPath: string,
  result: InstallResult,
  generation: string,
  approved: ApprovedSkills
): Promise<HomeSkillReceipt | undefined> {
  if (!result.installDigest || approved.skills.length === 0) return;
  const root = path.join(
    projectScopeRoot(await realpath(projectPath)),
    'plugins',
    result.packageName
  );
  if (path.resolve(result.installPath) !== root || (await realpath(root)) !== root) return;
  const skills = await verifyLandedHomeSkillFiles(
    root,
    result.installDigest,
    result.packageName,
    approved.skills
  );
  if (skills.length > 0) return { generation, contentHash: approved.contentHash, skills };
}

/** Persist the install metadata and project index after the flow has landed the package. */
export async function recordLandedInstall(input: {
  dorkHome: string;
  logger: Logger;
  projectPath: string | undefined;
  staged: StagedPackage;
  result: InstallResult;
  shippedHash: { contentHash?: string; npmResolutionFingerprint?: string };
  stagedScheduleWarnings: string[];
  approvedSkills: ApprovedSkills | undefined;
}): Promise<void> {
  const {
    dorkHome,
    logger,
    projectPath,
    staged,
    result,
    shippedHash,
    stagedScheduleWarnings,
    approvedSkills,
  } = input;
  // Turn the package's inline schedules into files. Type-agnostic and
  // therefore here rather than in each flow: a schedule means the same thing
  // whichever of the four types shipped it, and three copies of this call
  // would be three chances to drift. It runs AFTER the flow because it
  // writes into the skills root the install is scoped to. (`skillRef`
  // entries were written into the staged tree above.)
  //
  // Failures warn rather than fail: the package is already installed and
  // working, and the schedule problems that genuinely justify refusing an
  // install were caught in `resolveAndValidate`, before anything touched
  // disk. See `lib/schedules/materialize-schedules.ts`.
  const materialized = await materializePackageSchedules({
    manifest: staged.manifest,
    installPath: result.installPath,
    forms: 'inline',
    dorkHome: dorkHome,
    projectPath: projectPath,
    logger: logger,
  });
  result.warnings.push(...stagedScheduleWarnings, ...materialized.warnings);

  // Persist install provenance to `.dork/install-metadata.json` so the
  // update flow can scope its marketplace lookups, the routes layer can
  // surface "installed from" / "installed at" to API clients, and (DOR-147)
  // downstream consumers (reinstall integrity, `dorkos contribute`) can
  // trace an installed package back to its source repo/ref/commit.
  // Best-effort: a metadata write failure is logged but does not fail
  // the install — the package itself is already on disk.
  const generation =
    projectPath && result.ok && result.type === 'plugin' ? randomUUID() : undefined;
  let recordedGeneration: string | undefined;
  try {
    const provenance = deriveSourceProvenance(staged.resolved);
    // Claude Code's chain, not the manifest: a Claude-Code-only package's
    // synthesized manifest says 0.0.0 whatever plugin.json states. The
    // commit is deliberately left out, so `version` stays a version string
    // and the commit keeps its own field.
    const resolvedVersion = resolvePackageVersion({
      declaredVersion: staged.declaredVersion,
      entryVersion: staged.resolved.entryVersion,
    });
    await writeInstallMetadata(result.installPath, {
      name: result.packageName,
      version: resolvedVersion?.version ?? result.version,
      type: result.type,
      installedFrom: staged.resolved.marketplaceName,
      installedAt: new Date().toISOString(),
      sourceRepo: provenance.sourceRepo,
      sourceRef: provenance.sourceRef,
      commitSha: staged.commitSha,
      ...(staged.resolved.entryVersion !== undefined && {
        entryVersion: staged.resolved.entryVersion,
      }),
      ...(staged.sourceKey !== undefined && { sourceKey: staged.sourceKey }),
      // A could-not-check line is the result's only, never the package's (DOR-2395).
      ...(recordableDependencyWarnings(result.dependencyWarnings).length > 0 && {
        dependencyWarnings: recordableDependencyWarnings(result.dependencyWarnings),
      }),
      // The uninstall receipt: skill directories this install generated
      // OUTSIDE the package's own install root, which removing the package
      // would otherwise leave behind firing forever.
      ...(materialized.generatedPaths.length > 0 && {
        generatedSchedulePaths: materialized.generatedPaths,
      }),
      // What was installed, as it arrived (hashed above, never re-hashed
      // after npm wrote into it): what a person's approval of a global
      // package binds (DOR-2306). Left out if it could not be hashed, which
      // holds the package back until someone reviews it. With it, from the
      // same walk, what steered npm to exact library versions (DOR-2393).
      ...shippedHash,
      ...(generation !== undefined && { installGeneration: generation }),
    });
    recordedGeneration = generation;
  } catch (metaErr) {
    logger.warn('[marketplace-installer] failed to write install-metadata.json', {
      packageName: result.packageName,
      installPath: result.installPath,
      error: metaErr instanceof Error ? metaErr.message : String(metaErr),
    });
    // The receipt is the ONLY record of the directories this install
    // generated outside the package. Without it, uninstall has no safe way
    // to find them — it deletes from the receipt and never by scanning — so
    // they would outlive the package permanently, with the install still
    // reporting success. Name them, so a person has the list the file was
    // supposed to keep.
    if (materialized.generatedPaths.length > 0) {
      result.warnings.push(
        `DorkOS could not record what this package installed, so removing it later will ` +
          `leave its scheduled tasks behind. Delete these folders by hand if you uninstall ` +
          `it: ${materialized.generatedPaths.join(', ')}`
      );
    }
  }

  // DOR-2249: the package cache's sweep keeps the tree an install records,
  // but it only finds project installs through the agent registry, which
  // misses unregistered folders. This record is how it finds the rest.
  if (projectPath && isInsideDir(projectPath, result.installPath)) {
    // Where it came from, recorded HERE rather than trusted from the
    // sidecar inside the project later: this record is the only proof of
    // a project copy's origin (spec `flow-multiproject` §9.1). Only a
    // branch or tag of the source repository counts, and the staged
    // folder's digest is kept so a later write anywhere in the plugin
    // never inherits the origin.
    const source = trustedSourceOfInstall({
      sourceRepo: deriveSourceProvenance(staged.resolved).sourceRepo,
      sourceKey: staged.sourceKey,
    });
    const receipt =
      source &&
      staged.commitSha &&
      /^[0-9a-f]{40}$/.test(staged.commitSha) &&
      result.installDigest &&
      recordedGeneration &&
      approvedSkills
        ? await receiptForSlot(projectPath, result, recordedGeneration, approvedSkills).catch(
            () => undefined
          )
        : undefined;
    try {
      await recordProjectInstall(dorkHome, {
        projectPath,
        installRoot: result.installPath,
        name: result.packageName,
        ...(receipt && { homeSkillReceipt: receipt }),
        ...(staged.commitSha !== undefined && { commitSha: staged.commitSha }),
        ...(staged.sourceKey !== undefined && { subpath: staged.sourceKey.subpath }),
        ...(source !== null &&
          result.installDigest !== undefined && {
            source,
            installDigest: result.installDigest,
          }),
      });
    } catch (err) {
      // Best-effort like the sidecar: the package is installed; at worst
      // its cached tree is fetched again later.
      logger.warn('[marketplace-installer] failed to record the project install', {
        packageName: result.packageName,
        installPath: result.installPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * True when `target` is `dir` or inside it.
 *
 * @param dir - Absolute directory path.
 * @param target - Absolute path to test.
 */
function isInsideDir(dir: string, target: string): boolean {
  const rel = path.relative(dir, target);
  return rel === '' || (rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel));
}
