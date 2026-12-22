/**
 * Skill-pack install flow.
 *
 * Implements the spec contract for `installSkillPack` from
 * marketplace-02-install § 4.3 — copies a downloaded package into the
 * staging directory, re-validates every `SKILL.md` via `@dorkos/skills`,
 * then atomically renames staging onto the install root. Skills are
 * picked up by Claude Code on next discovery; tasks by the
 * `task-file-watcher`. There is no explicit registration step.
 *
 * @module services/marketplace/flows/install-skill-pack
 */
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { PACKAGE_TEXT_MAX_BYTES, readTextFileWithin } from '@dorkos/shared/bounded-read';
import type { SkillPackPackageManifest } from '@dorkos/marketplace';
import type { Logger } from '@dorkos/shared/logger';
import { SkillFrontmatterSchema } from '@dorkos/skills';
import { parseSkillFile } from '@dorkos/skills/parser';
import { atomicMove } from '../lib/atomic-move.js';
import { installRootDirForType } from '../lib/install-roots.js';
import { installStagedNpmDependencies } from '../lib/npm-dependencies.js';
import { isKeptVersionTree } from '../previous/kept-version.js';
import { stagePackageContents } from '../lib/stage-package.js';
import { flowOwnership } from '../lib/flow-ownership.js';
import { runTransaction } from '../transaction.js';
import type { InstallRequest, InstallResult } from '../types.js';

/** Filename every skill manifest must use. Mirrors `@dorkos/skills`' constant. */
const SKILL_FILENAME = 'SKILL.md';

/**
 * Constructor dependencies for {@link SkillPackInstallFlow}. `dorkHome`
 * is required (no fallback) per the dork-home convention.
 */
export interface SkillPackFlowDeps {
  /** Resolved DorkOS data directory (e.g. `~/.dork` or test temp). */
  dorkHome: string;
  /** Structured logger for diagnostics. */
  logger: Logger;
}

/**
 * Install flow for skill-pack packages. Wraps the staged-rename
 * transaction so failed installs leave zero residue and, on a reinstall,
 * the previous installation at the target is restored if activation fails.
 */
export class SkillPackInstallFlow {
  constructor(private readonly deps: SkillPackFlowDeps) {}

  /**
   * Install a skill-pack package.
   *
   * @param packagePath - Filesystem path to the downloaded package source
   * @param manifest - Validated skill-pack manifest from `.dork/manifest.json`
   * @param opts - Original install request (used for `projectPath`)
   * @returns Fully populated {@link InstallResult}
   */
  async install(
    packagePath: string,
    manifest: SkillPackPackageManifest,
    opts: InstallRequest
  ): Promise<InstallResult> {
    const installRoot = computeInstallRoot(this.deps.dorkHome, manifest.name, opts.projectPath);
    // Filled during `stage` by the npm dependency step; read after the
    // transaction commits, so a rolled-back install reports nothing.
    const warnings: string[] = [];
    const { ownership, finish } = flowOwnership(manifest, opts);
    await runTransaction({
      name: `install-skill-pack-${manifest.name}`,
      target: installRoot,
      stage: (staging) =>
        stageSkillPack(packagePath, staging.path, installRoot, warnings, this.deps.logger),
      activate: (staging) => activateSkillPack(staging.path, installRoot),
      ownership,
    });
    return finish(buildInstallResult(manifest, installRoot, warnings));
  }
}

/**
 * Compute the absolute install root for a skill-pack. Project-local
 * installs go under `<projectPath>/.dork/plugins/<name>/`; global
 * installs go under `<dorkHome>/plugins/<name>/`.
 *
 * @internal
 */
function computeInstallRoot(
  dorkHome: string,
  packageName: string,
  projectPath: string | undefined
): string {
  if (projectPath) {
    return path.join(projectPath, '.dork', 'plugins', packageName);
  }
  return path.join(dorkHome, installRootDirForType('skill-pack'), packageName);
}

/**
 * Copy the package into the staging directory, install any npm dependencies it
 * declares, then re-validate every SKILL.md against the `@dorkos/skills`
 * parser. Throws a clear error naming the offending file if any frontmatter
 * fails validation. The copy strips symlinks ({@link stagePackageContents}) so
 * a malicious package cannot smuggle a link that escapes the install root
 * (DOR-279).
 *
 * The npm step runs on the staged tree so its `node_modules` is activated by
 * the same atomic move as the package files (DOR-1341); it never throws, and
 * appends any problem to `warnings` instead.
 *
 * @internal
 */
async function stageSkillPack(
  packagePath: string,
  stagingPath: string,
  installRoot: string,
  warnings: string[],
  logger: Logger
): Promise<void> {
  await stagePackageContents(packagePath, stagingPath, logger);
  warnings.push(
    ...(await installStagedNpmDependencies({
      frozenLockfile: isKeptVersionTree(packagePath),
      stagingDir: stagingPath,
      installPath: installRoot,
      logger,
    }))
  );
  const skillFiles = await findSkillFiles(stagingPath);
  for (const absFile of skillFiles) {
    await validateSkillFile(absFile);
  }
}

/**
 * Move staging → install root via {@link atomicMove}, which performs an
 * atomic `fs.rename` on the same filesystem and falls back to
 * `cp` + `rm` on cross-device (`EXDEV`) moves — common on Linux CI
 * runners where `os.tmpdir()` lives on a distinct volume from the
 * user's home directory.
 *
 * @internal
 */
async function activateSkillPack(
  stagingPath: string,
  installRoot: string
): Promise<{ installPath: string }> {
  await mkdir(path.dirname(installRoot), { recursive: true });
  await atomicMove(stagingPath, installRoot);
  return { installPath: installRoot };
}

/**
 * Construct the public {@link InstallResult} returned to callers.
 *
 * @internal
 */
function buildInstallResult(
  manifest: SkillPackPackageManifest,
  installPath: string,
  warnings: string[]
): InstallResult {
  return {
    ok: true,
    packageName: manifest.name,
    version: manifest.version,
    type: 'skill-pack',
    installPath,
    manifest,
    warnings: [...warnings],
    dependencyWarnings: [...warnings],
  };
}

/**
 * Recursively walk `root` and return absolute paths for every file
 * named `SKILL.md`. Uses Node's native `readdir({ recursive: true })`
 * (Node ≥ 20) so no glob dependency is required.
 *
 * @internal
 */
async function findSkillFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const matches: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name !== SKILL_FILENAME) continue;
    // `entry.parentPath` is preferred (Node 20.12+); fall back to `entry.path`
    // for older runtimes used in CI matrices.
    const parent = entry.parentPath ?? (entry as { path?: string }).path ?? root;
    if (isUnderNodeModules(path.relative(root, parent))) continue;
    matches.push(path.join(parent, entry.name));
  }
  return matches;
}

/**
 * True when a package-relative directory path sits inside a `node_modules`
 * tree at any depth.
 *
 * Vendored dependencies are not the package's skills, and treating them as
 * such is actively harmful in two ways. A dependency shipping any file named
 * `SKILL.md` that DorkOS's parser rejects would make {@link validateSkillFile}
 * throw, rolling the whole install back over a file the package author neither
 * wrote nor can fix — the exact opposite of the warn-don't-fail policy the npm
 * step is built on. And a real dependency tree is thousands of files to stat
 * for nothing. The filter lives here rather than in the call order so it holds
 * however the flow is later rearranged.
 */
function isUnderNodeModules(relativeDir: string): boolean {
  if (relativeDir === '') return false;
  return relativeDir.split(path.sep).includes('node_modules');
}

/**
 * Every `SKILL.md` under a package that DorkOS's parser rejects, one sentence
 * each (outside `node_modules`). Content-only, so the installer runs it before
 * an update's uninstall half (DOR-2245).
 *
 * @param packagePath - A package tree, staged or at its source.
 * @returns One problem per rejected file; empty when all parse.
 */
export async function skillFileProblems(packagePath: string): Promise<string[]> {
  const problems: string[] = [];
  for (const absFile of await findSkillFiles(packagePath)) {
    try {
      await validateSkillFile(absFile);
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  return problems;
}

/**
 * Parse a single SKILL.md file via `@dorkos/skills` and throw a clear
 * `Error` on failure. The error message includes both the offending
 * file path and the parser's diagnostic so the install transaction
 * surfaces it directly to the user.
 *
 * @internal
 */
async function validateSkillFile(absFile: string): Promise<void> {
  const content = await readTextFileWithin(absFile, PACKAGE_TEXT_MAX_BYTES, 'The SKILL.md');
  const result = parseSkillFile(absFile, content, SkillFrontmatterSchema);
  if (!result.ok) {
    throw new Error(`Invalid SKILL.md at ${absFile}: ${result.error}`);
  }
}
