/**
 * Permission preview builder — walks a downloaded marketplace package and
 * produces a `PermissionPreview` describing every effect the install will
 * have on disk and on the running system.
 *
 * The builder is constructor-injected with `dorkHome` (the resolved data
 * directory — never derived from `os.homedir()`) and a `ConflictDetectorLike`
 * dependency. The interface is forward-declared in this file so the builder
 * can be constructed against either the real `ConflictDetector` (sibling
 * `conflict-detector.ts`) or a test double without a circular import.
 *
 * @module services/marketplace/preview/permission-preview
 */
import { readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { PACKAGE_TEXT_MAX_BYTES, readPackageFileWithin } from '@dorkos/shared/bounded-read';
import type { MarketplacePackageManifest } from '@dorkos/marketplace';
import { EFFECT_BEARING_PATHS, PackageTypeSchema } from '@dorkos/marketplace';
import { describePackageLink, findPackageLinks } from '@dorkos/marketplace/package-links';
import { parseSkillFile } from '@dorkos/skills/parser';
import { SkillFrontmatterSchema, hasSchedule } from '@dorkos/skills';
import { declaredContributions, ExtensionManifestSchema } from '@dorkos/extension-api';
import { declaredSet } from '../../extensions/isolation/permission-coverage.js';
import { hasServerHalf } from '../../extensions/isolation/server-half.js';
import { clampSchedulePermissionMode } from '../../tasks/schedule-permission-clamp.js';
import { describeAppsLeftOut, isAppsPath, leavesAppsOut } from '../lib/extension-scope.js';
import { installRootDirForType } from '../lib/install-roots.js';
import { readInstallMetadata } from '../installed-metadata.js';
import { readNpmDependencies } from '../lib/npm-dependencies.js';
import { pinFromLockfile } from '../lib/npm-lockfile.js';
import { readPluginJson } from '../lib/declarations/package-declarations.js';
import { readPackageHooks } from '../lib/declarations/package-hooks.js';
import { readPackagePrograms } from '../lib/declarations/package-programs.js';
import { readPackageSkills } from '../lib/declarations/package-skills.js';
import { packageSchedules, scheduleDisplayName } from '../lib/declarations/package-schedules.js';
import type {
  ConflictReport,
  PermissionPreview,
  PreviewExtensionIsolation,
  PreviewSchedule,
} from '../types.js';

/** Directory names ignored when walking the package contents. */
const IGNORED_DIRECTORIES = new Set(['node_modules', '.git', 'dist']);

/**
 * Forward-declared interface for the conflict detector. The real
 * `ConflictDetector` class (sibling task 2.2) implements this structurally;
 * declaring it here avoids a circular import on a not-yet-existing module.
 */
export interface ConflictDetectorLike {
  /**
   * Inspect the staged package against the currently-installed state and
   * return any collisions found.
   */
  detect(ctx: {
    packagePath: string;
    manifest: MarketplacePackageManifest;
    dorkHome: string;
    projectPath?: string;
    /** This install leaves the package's apps out (DOR-3539). */
    omitApps?: boolean;
  }): Promise<ConflictReport[]>;
}

/** Options for {@link PermissionPreviewBuilder.build}. */
export interface BuildPreviewOptions {
  /** Project path for project-local installs (defaults to global). */
  projectPath?: string;
}

/**
 * Computes the on-disk install root the preview's `fileChanges` paths resolve
 * against, via the shared type → install-root mapping (`lib/install-roots.ts`)
 * so the preview always shows the same destination the install flow writes to
 * — plugins/skill-packs/adapters under `plugins/`, agents under `agents/`,
 * Shapes under `shapes/`.
 *
 * Shapes are global-only (`install-shape.ts` accepts `projectPath` for
 * signature symmetry but ignores it), so a Shape preview always resolves
 * against `dorkHome` — showing a project-local destination the install would
 * never write to would be a lie.
 */
function computeInstallRoot(
  dorkHome: string,
  manifest: MarketplacePackageManifest,
  projectPath: string | undefined
): string {
  const rootDir = installRootDirForType(manifest.type);
  if (projectPath && manifest.type !== 'shape') {
    return join(projectPath, '.dork', rootDir, manifest.name);
  }
  return join(dorkHome, rootDir, manifest.name);
}

/**
 * Recursively yield every file path under `root`, skipping
 * `IGNORED_DIRECTORIES`. Returns paths relative to `root`.
 */
async function walkPackageFiles(root: string): Promise<string[]> {
  const results: string[] = [];

  async function visit(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(entry.name)) continue;
        await visit(join(dir, entry.name));
        continue;
      }
      if (entry.isFile()) {
        results.push(relative(root, join(dir, entry.name)));
      }
    }
  }

  await visit(root);
  return results;
}

/** Returns true if `path` exists on disk (file or directory). */
async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read every `extension.json` under `<packagePath>/.dork/extensions/<id>/` and
 * return the parsed manifests. Invalid manifests are silently skipped — the
 * package validator (separate concern) is responsible for surfacing schema
 * errors before the preview ever runs.
 */
async function readExtensionManifests(
  packagePath: string
): Promise<Array<{ id: string; manifest: ReturnType<typeof ExtensionManifestSchema.parse> }>> {
  const extRoot = join(packagePath, ...EFFECT_BEARING_PATHS.extensions.split('/'));
  if (!(await pathExists(extRoot))) return [];

  const entries = await readdir(extRoot, { withFileTypes: true });
  const results: Array<{
    id: string;
    manifest: ReturnType<typeof ExtensionManifestSchema.parse>;
  }> = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(extRoot, entry.name, 'extension.json');
    if (!(await pathExists(manifestPath))) continue;
    try {
      // Inside the package, never through a link out of it (DOR-2319).
      const raw = await readPackageFileWithin(
        packagePath,
        join(EFFECT_BEARING_PATHS.extensions, entry.name, 'extension.json'),
        PACKAGE_TEXT_MAX_BYTES,
        "The package's extension.json"
      );
      const parsed = ExtensionManifestSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        results.push({ id: entry.name, manifest: parsed.data });
      }
    } catch {
      // Malformed JSON or unreadable file — surfaced elsewhere; skip here.
    }
  }

  return results;
}

/**
 * Read every `SKILL.md` under `<packagePath>/.dork/tasks/<name>/` via the
 * shared `@dorkos/skills` parser. Files without a readable `schedule:` block are
 * skipped, as are invalid ones.
 *
 * A skill declares its schedule's permission mode (`schedule.permissions`,
 * default `acceptEdits`) and whether it is active on arrival
 * (`schedule.enabled`, default `true`), so a scheduled job from this source is
 * disclosed with exactly the same detail as a Shape's `schedules[]` entry —
 * including the clamp. A file on
 * disk cannot arm an unattended bypass any more than a manifest can
 * (`services/tasks/schedule-permission-clamp.ts`), so reporting the raw
 * declaration would warn a person about a job the install would never create.
 * See {@link readManifestSchedules} for the whole of that reasoning.
 *
 * ## The one case this under-reports, said rather than papered over
 *
 * `upsertFromFile` lets a file KEEP a `bypassPermissions` the schedule row
 * already holds, when the row is active and its prompt, cron and timezone still
 * match the file. So re-installing a package over a task whose bypass a person raised
 * themselves, with byte-identical content, keeps that bypass while this preview
 * says `acceptEdits`.
 *
 * Reporting it truthfully means resolving each staged SKILL.md to its install
 * destination, reading the row there, and re-running the keep rule — a second
 * copy of the decision in the one place a drifting copy does most harm, plus a
 * `TaskStore` dependency on a builder that is otherwise pure. It is not worth
 * that: the case is narrow (an unchanged reinstall over a mode the person set),
 * and the direction of the error is under-claiming a permission the person
 * granted on that exact task and can see on it. Every case where the install
 * would GRANT more than the preview shows is already impossible — a changed
 * file, or a task that is not already raised, clamps.
 */
async function readTaskSkills(packagePath: string): Promise<PreviewSchedule[]> {
  const tasksRoot = join(packagePath, ...EFFECT_BEARING_PATHS.tasks.split('/'));
  if (!(await pathExists(tasksRoot))) return [];

  const entries = await readdir(tasksRoot, { withFileTypes: true });
  const results: PreviewSchedule[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillPath = join(tasksRoot, entry.name, 'SKILL.md');
    if (!(await pathExists(skillPath))) continue;
    try {
      const content = await readPackageFileWithin(
        packagePath,
        join(EFFECT_BEARING_PATHS.tasks, entry.name, 'SKILL.md'),
        PACKAGE_TEXT_MAX_BYTES,
        'The SKILL.md'
      );
      // Read with the UNIFIED schema since DOR-1486: scheduling lives in the
      // `schedule:` block, and a package still shipping the retired top-level
      // fields declares no schedule at all — nothing materializes it, nothing
      // discovers it, so there is nothing to disclose.
      const parsed = parseSkillFile(skillPath, content, SkillFrontmatterSchema);
      if (parsed.ok && hasSchedule(parsed.definition.meta)) {
        const { schedule } = parsed.definition.meta;
        results.push({
          name: parsed.definition.meta.name,
          cron: schedule.cron ?? null,
          permissionMode: clampSchedulePermissionMode(schedule.permissions).mode,
          startsEnabled: schedule.enabled,
        });
      }
    } catch {
      // Unreadable SKILL.md — skip; validator surfaces these errors.
    }
  }

  return results;
}

/**
 * Read a Shape manifest's declared `schedules[]`. Non-Shape manifests carry no
 * such field and yield nothing.
 *
 * Both fields report what the install will ACTUALLY do, not what the package
 * asked for, because two apply-time rules override the manifest and a preview
 * that echoed the raw declaration would be wrong in the alarming direction:
 *
 * - `permissionMode` is run through the same clamp `apply-shape.ts` applies, so
 *   a Shape that requests `bypassPermissions` is disclosed as the mode it
 *   actually gets. Echoing the request would warn a person that an unattended
 *   job can run any command when the installer would never allow it. The same
 *   clamp covers `.dork/tasks/<name>/SKILL.md` (see {@link readTaskSkills}),
 *   because both sources end at the same schedule row — with one narrow
 *   under-report on the file path, named there.
 * - `startsEnabled` reads `startEnabled`, the field that decides this since
 *   DOR-607. The retired `startDisabled` is deliberately NOT consulted: it is
 *   declared in the schema only so apply-time can tell an author it is stale,
 *   and nothing reads its value. Inverting it here would report every schedule
 *   in a modern manifest as starting switched on, since the key is absent.
 *
 * `apply-shape.ts` may still force a schedule off when its bound agent is
 * missing at apply time, which cannot be known before the install runs, so a
 * `true` here remains the more permissive of the two possible outcomes.
 */
function readManifestSchedules(manifest: MarketplacePackageManifest): PreviewSchedule[] {
  // Every type that can declare a schedule is disclosed, not just Shapes
  // (DOR-1487). The gate here used to be `type !== 'shape'` because the slot was
  // Shape-only; leaving it would have made a plugin's cron the one kind of
  // unattended work a person approves an install without being shown.
  // `packageSchedules` also answers for `adapter`, which has no slot at all.
  return packageSchedules(manifest).map((schedule, index) => ({
    // A by-reference schedule is named by the skill it runs; an inline one
    // carries its own name.
    name: scheduleDisplayName(schedule, index),
    cron: schedule.cron ?? null,
    // Coalesced to the schema's own defaults, exactly as the materializer does.
    // Not every manifest reaching the preview was parsed — one read off disk by
    // an older build arrives with these keys missing — and this is the consent
    // surface: an `undefined` here renders as a blank where a permission mode
    // should be, which reads as "nothing to worry about" for the one field that
    // says what an unattended job may do.
    permissionMode: clampSchedulePermissionMode(schedule.permissionMode ?? 'acceptEdits').mode,
    startsEnabled: schedule.startEnabled ?? false,
  }));
}

/**
 * Parse a single requires declaration of the form `<type>:<name>` or
 * `<type>:<name>@<version>`.
 */
function parseRequiresDeclaration(decl: string): { type: string; name: string; version?: string } {
  const colonIdx = decl.indexOf(':');
  const type = decl.slice(0, colonIdx);
  const rest = decl.slice(colonIdx + 1);
  const atIdx = rest.indexOf('@');
  if (atIdx === -1) {
    return { type, name: rest };
  }
  return { type, name: rest.slice(0, atIdx), version: rest.slice(atIdx + 1) };
}

/**
 * Resolve a single dependency declaration against the installed state on
 * disk, probing the declared type's install root via the shared mapping
 * (`lib/install-roots.ts`): plugin/skill-pack/adapter requirements under
 * `<dorkHome>/plugins/<name>`, agents under `<dorkHome>/agents/<name>`,
 * Shapes under `<dorkHome>/shapes/<name>`. A declaration whose type is not a
 * known package type falls back to the `plugins/` root (the pre-mapping
 * behavior for unrecognized types).
 */
async function resolveRequirement(
  dorkHome: string,
  decl: string
): Promise<{ type: string; name: string; version?: string; satisfied: boolean }> {
  const parsed = parseRequiresDeclaration(decl);
  const parsedType = PackageTypeSchema.safeParse(parsed.type);
  const root = parsedType.success ? installRootDirForType(parsedType.data) : 'plugins';
  const candidate = join(dorkHome, root, parsed.name);
  const satisfied = await pathExists(candidate);
  return { ...parsed, satisfied };
}

/** Everything a package declares that runs on its own, and whatever of it could not be read. */
export type RunnableDeclarations = Pick<
  PermissionPreview,
  | 'hooks'
  | 'unreadableHooks'
  | 'skillTools'
  | 'skillCommands'
  | 'mcpServers'
  | 'lspServers'
  | 'monitors'
  | 'executables'
  | 'unreadableDeclarations'
>;

/**
 * Read everything a package directory declares that runs on its own: hooks
 * (plugin, plugin.json, and skill or command frontmatter), each skill's
 * `allowed-tools`, MCP and language servers, monitors and `bin/` commands,
 * plus every declaration that could not be read.
 *
 * The one reader for both sides of a consent: the install preview a person
 * approves reads a staged package with it, and global activation reads the
 * installed package with it (`global-plugin-consent.ts`), so the two can only
 * disagree when the files do.
 *
 * For an agent package it also reads the skills and commands its sessions
 * load from its working directory (`.claude/skills`, `.claude/commands`,
 * `.agents/skills`, DOR-2314). The rest of what a harness loads from there is
 * refused at validation (`@dorkos/marketplace` `agent-workspace-config`).
 *
 * @param packagePath - Absolute path to a package directory, staged or installed.
 * @param options.agentWorkspace - The package is an agent: its folder is the
 *   working directory its sessions run in.
 * @returns The runnable declarations, verbatim.
 */
export async function readRunnableDeclarations(
  packagePath: string,
  { agentWorkspace = false }: { agentWorkspace?: boolean } = {}
): Promise<RunnableDeclarations> {
  const pluginJson = await readPluginJson(packagePath);
  const hookDeclarations = await readPackageHooks(packagePath, pluginJson);
  // A skill's or command's frontmatter hooks run while it is in use, and the
  // model picks skills by description, so they are listed with the plugin's.
  const skills = await readPackageSkills(packagePath, pluginJson, agentWorkspace);
  const programs = await readPackagePrograms(packagePath, pluginJson);
  return {
    hooks: [...hookDeclarations.hooks, ...skills.hooks],
    unreadableHooks: [...hookDeclarations.unreadable, ...skills.unreadable],
    skillTools: skills.skillTools,
    skillCommands: skills.skillCommands,
    mcpServers: programs.mcpServers,
    lspServers: programs.lspServers,
    monitors: programs.monitors,
    executables: programs.executables,
    unreadableDeclarations: programs.unreadable,
  };
}

/**
 * Builds {@link PermissionPreview} reports for marketplace package installs.
 *
 * Each `build()` call walks the staged package directory, reads the bundled
 * extension/task/hook/adapter metadata, and resolves declared requirements
 * against the running system — without mutating any state.
 */
export class PermissionPreviewBuilder {
  /**
   * Construct a builder bound to a specific data directory and conflict
   * detector. Both dependencies are injected so the builder is fully
   * testable in isolation.
   *
   * @param dorkHome - Resolved DorkOS data directory (see `.claude/rules/dork-home.md`).
   * @param conflictDetector - Conflict detector consulted by every `build()`
   *   call to populate `preview.conflicts`.
   */
  constructor(
    private readonly dorkHome: string,
    private readonly conflictDetector: ConflictDetectorLike
  ) {}

  /**
   * Build a {@link PermissionPreview} for an already-fetched package staged at
   * `packagePath`. The preview enumerates:
   *
   * - `fileChanges` — every file the install will create or modify, with the
   *   destination resolved against `dorkHome` (or the project-local install
   *   root) per package type.
   * - `extensions` — every `.dork/extensions/<id>/extension.json` discovered
   *   in the package, expanded into `{ id, slots, isolation }` where `slots`
   *   are the extension's enabled `contributions` keys and `isolation` is where
   *   it runs and what it may reach (DOR-2686).
   * - `hooks` — every shell command declared in the package's
   *   `hooks/hooks.json` and plugin.json `hooks` (`lib/declarations/package-hooks.ts`),
   *   flattened to `{ event, matcher?, command }` with the command verbatim,
   *   plus every hook in a skill's or command's frontmatter, tagged with its
   *   `source` (`lib/declarations/package-skills.ts`), each one's `allowed-tools` in
   *   `skillTools`, and the shell commands its text runs in `skillCommands`.
   * - `unreadableHooks` — every hook declaration the package ships that could
   *   not be parsed. Reported separately so "declares hooks we could not read"
   *   never renders as "declares no hooks".
   * - `mcpServers`, `lspServers`, `monitors`, `executables` — every program
   *   the package starts on its own, from its default files and plugin.json
   *   (`lib/declarations/package-programs.ts`), verbatim. `unreadableDeclarations` names
   *   every declaration that could not be read or points outside the package.
   * - `schedules` — every scheduled job the install creates, from both
   *   `.dork/tasks/<name>/SKILL.md` (parsed via `@dorkos/skills`) and a Shape
   *   manifest's `schedules[]`, captured as
   *   `{ name, cron, permissionMode, startsEnabled }`.
   * - `secrets` — secret declarations sourced from each extension manifest's
   *   `serverCapabilities.secrets` array (deduplicated by `key`).
   * - `npmDependencies` — the `dependencies` map of the package's own
   *   `package.json`, so the dialog can say which libraries the install will
   *   fetch from the npm registry before the person approves that network call
   *   (DOR-1341). Only the package root is read; nested workspaces are not
   *   chased. `node_modules` stays out of `fileChanges` as it always has —
   *   listing thousands of vendored files would bury the package's own.
   * - `externalHosts` — hosts sourced from each extension manifest's
   *   `serverCapabilities.externalHosts` array, plus the `allow.net` hosts of
   *   each extension that runs separately (deduplicated). The
   *   marketplace manifest schema does not currently expose a top-level
   *   `externalHosts` field, so package-level hosts are not surfaced here.
   * - `requires` — `manifest.requires` declarations resolved against the
   *   installed packages under every global install root (`plugins/`,
   *   `agents/`, `shapes/`), tagged with `satisfied: boolean`.
   * - `conflicts` — every collision returned by the injected
   *   {@link ConflictDetectorLike} for the staged package against the active
   *   scope.
   *
   * @param packagePath - Absolute path to the staged package directory.
   * @param manifest - Parsed marketplace package manifest.
   * @param opts - Optional build options (e.g., project-local install path).
   */
  async build(
    packagePath: string,
    manifest: MarketplacePackageManifest,
    opts: BuildPreviewOptions = {}
  ): Promise<PermissionPreview> {
    const installRoot = computeInstallRoot(this.dorkHome, manifest, opts.projectPath);

    const preview: PermissionPreview = {
      fileChanges: [],
      extensions: [],
      hooks: [],
      unreadableHooks: [],
      mcpServers: [],
      lspServers: [],
      monitors: [],
      executables: [],
      skillTools: [],
      skillCommands: [],
      skippedLinks: [],
      unreadableDeclarations: [],
      schedules: [],
      secrets: [],
      npmDependencies: [],
      externalHosts: [],
      requires: [],
      conflicts: [],
    };

    // A plugin that keeps its apps for all agents, installed into one project,
    // places none of them, so none are listed (DOR-3539).
    const omitApps = leavesAppsOut(manifest, opts.projectPath, this.dorkHome);
    preview.fileChanges = await this.computeFileChanges(packagePath, installRoot, omitApps);

    const extensionManifests = omitApps ? [] : await readExtensionManifests(packagePath);
    const extRoot = join(packagePath, ...EFFECT_BEARING_PATHS.extensions.split('/'));
    preview.extensions = await Promise.all(
      extensionManifests.map(async ({ id, manifest: extManifest }) => ({
        id,
        // The places it will show in, and only those (DOR-4282); unknown keys
        // are left out, so the card names only places DorkOS has.
        slots: declaredContributions(extManifest),
        isolation: isolationOfManifest(extManifest),
        hasServer: await hasServerHalf(join(extRoot, id), extManifest),
        secrets: (extManifest.serverCapabilities?.secrets ?? []).map(
          ({ key, required, description }) => ({
            key,
            required,
            ...(description ? { description } : {}),
          })
        ),
      }))
    );

    Object.assign(
      preview,
      await readRunnableDeclarations(packagePath, { agentWorkspace: manifest.type === 'agent' })
    );

    // Staging drops every shortcut, so each one is named rather than a skill
    // folder silently missing once installed (DOR-2319).
    preview.skippedLinks = (await findPackageLinks(packagePath)).map((link) => ({
      path: link.path,
      message: describePackageLink(link),
    }));

    preview.schedules = [
      ...(await readTaskSkills(packagePath)),
      ...readManifestSchedules(manifest),
    ];
    preview.secrets = collectSecrets(extensionManifests);
    // Each library says whether the package's lockfile pins it (DOR-2394).
    preview.npmDependencies = await pinFromLockfile(
      packagePath,
      await readNpmDependencies(packagePath)
    );
    preview.externalHosts = collectExternalHosts(extensionManifests);
    preview.requires = await Promise.all(
      manifest.requires.map((decl) => resolveRequirement(this.dorkHome, decl))
    );

    preview.conflicts = await this.conflictDetector.detect({
      packagePath,
      manifest,
      dorkHome: this.dorkHome,
      projectPath: opts.projectPath,
      omitApps,
    });

    if (omitApps) {
      const shared = await readInstallMetadata(
        join(this.dorkHome, installRootDirForType(manifest.type), manifest.name)
      );
      const sharedVersion = shared?.version ?? null;
      preview.appsLeftOut = {
        version: manifest.version,
        sharedVersion,
        description: describeAppsLeftOut(
          manifest.displayName ?? manifest.name,
          manifest.version,
          sharedVersion
        ),
      };
    }

    return preview;
  }

  /**
   * Walk the staged package and emit a `fileChanges` entry for every file,
   * tagged `modify` if the destination already exists or `create` otherwise.
   * `omitApps` leaves out the apps folder, which such an install never places.
   */
  private async computeFileChanges(
    packagePath: string,
    installRoot: string,
    omitApps: boolean
  ): Promise<PermissionPreview['fileChanges']> {
    const relativePaths = await walkPackageFiles(packagePath);
    const changes: PermissionPreview['fileChanges'] = [];
    for (const rel of relativePaths) {
      if (omitApps && isAppsPath(rel.split(sep).join('/'))) continue;
      const destPath = join(installRoot, rel);
      const exists = await pathExists(destPath);
      changes.push({ path: destPath, action: exists ? 'modify' : 'create' });
    }
    return changes;
  }
}

/**
 * Collapse all extension secrets into a single deduplicated list keyed by
 * `secret.key`. The first occurrence wins.
 */
function collectSecrets(
  extensions: Array<{ manifest: ReturnType<typeof ExtensionManifestSchema.parse> }>
): PermissionPreview['secrets'] {
  const seen = new Map<string, PermissionPreview['secrets'][number]>();
  for (const { manifest } of extensions) {
    const declared = manifest.serverCapabilities?.secrets ?? [];
    for (const secret of declared) {
      if (seen.has(secret.key)) continue;
      seen.set(secret.key, {
        key: secret.key,
        required: secret.required,
        description: secret.description,
      });
    }
  }
  return Array.from(seen.values());
}

/**
 * Where one extension runs and what it may reach (DOR-2686): the same set an
 * approval of it would record (`declaredSet`), so the install card and the
 * approval can never describe two different things.
 */
function isolationOfManifest(
  manifest: ReturnType<typeof ExtensionManifestSchema.parse>
): PreviewExtensionIsolation {
  // The places travel on the extension's own `slots` list.
  const { slots: _slots, ...set } = declaredSet(manifest);
  return set;
}

/**
 * Collapse all extension `externalHosts`, and the `allow.net` hosts of each
 * extension that runs separately (DOR-2686), into a single deduplicated list,
 * preserving first-seen order.
 */
function collectExternalHosts(
  extensions: Array<{ manifest: ReturnType<typeof ExtensionManifestSchema.parse> }>
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const { manifest } of extensions) {
    const caps = manifest.serverCapabilities;
    const hosts = [
      ...(caps?.externalHosts ?? []),
      ...(caps?.runtime === 'subprocess' ? (caps.allow?.net ?? []) : []),
    ];
    for (const host of hosts) {
      if (seen.has(host)) continue;
      seen.add(host);
      ordered.push(host);
    }
  }
  return ordered;
}
