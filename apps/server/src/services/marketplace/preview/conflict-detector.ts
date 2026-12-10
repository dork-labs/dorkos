/**
 * Conflict detector for marketplace package installs.
 *
 * Scans the current installed state under every install root of the active
 * scope (`plugins/`, `agents/`, `shapes/` — see `lib/install-roots.ts`) and the
 * staged package directory for the six collision classes the install spec
 * defines. Severity errors block install (unless `--force`); warnings
 * surface in the permission preview but allow the user to proceed.
 *
 * @module services/marketplace/preview/conflict-detector
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PACKAGE_TEXT_MAX_BYTES, readPackageFileWithin } from '@dorkos/shared/bounded-read';
import { parseFrontmatter } from '@dorkos/skills/frontmatter';
import { previewPackageSkillSkips, type SkippedPackageSkill } from '@dorkos/harness';
import { resolveDorkHome } from '../../../lib/dork-home.js';
import { projectUserSkills } from '../../harness/global-scope.js';
import type { MarketplacePackageManifest } from '@dorkos/marketplace';
import { isInstallSiblingName } from '@dorkos/shared/marketplace-schemas';
import type { AdapterManager } from '../../relay/adapter-manager.js';
import {
  INSTALL_ROOT_DIRS,
  installKey,
  installRootDirForType,
  installRootsUnder,
  projectScopeRoot,
  type InstallRootDir,
} from '../lib/install-roots.js';
import { hasPackageIdentity } from '../lib/locate-install.js';
import type { ConflictReport } from '../types.js';

/**
 * Input to {@link ConflictDetector.detect}. Captures everything the
 * detector needs to compare a staged package against the active scope.
 *
 * The `dorkHome` field mirrors the spec's API surface for cross-call
 * traceability, but the detector reads its own constructor-supplied
 * `dorkHome` (per `.claude/rules/dork-home.md` — no fallback chains).
 * If both are set they must agree; the constructor value wins.
 */
export interface ConflictDetectionContext {
  /** Path to the staged package directory being installed. */
  packagePath: string;
  /** Parsed package manifest. */
  manifest: MarketplacePackageManifest;
  /** Active dorkHome — informational; constructor value is authoritative. */
  dorkHome: string;
  /** Optional project path (for project-local scope checks). */
  projectPath?: string;
  /**
   * This install leaves the package's apps out (DOR-3539), so they bind no
   * slot here and rule 7 has nothing to warn about.
   */
  omitApps?: boolean;
}

/** A slot binding contributed by an extension manifest (`extension.json`). */
interface SlotBinding {
  slot: string;
  priority: number;
}

/** A scanned extension record from disk: id + every slot it binds. */
interface ExtensionRecord {
  packageName: string;
  extensionId: string;
  bindings: SlotBinding[];
}

/** A scanned SKILL.md record: name + cron field (if any) + owning package. */
interface SkillRecord {
  packageName: string;
  skillName: string;
  cron: string | null;
}

/**
 * A record read from an install root on disk, tagged with which root it came
 * from. The staged package has no install root yet, so only the installed side
 * carries this — and it has to, because {@link installKey} (root + name), not
 * the bare name, is a package's identity.
 */
type Installed<T> = T & { kind: InstallRootDir };

/**
 * Detect collisions between an incoming marketplace package and the
 * currently-installed set. Run before any disk mutation; the result is
 * surfaced in the permission preview.
 */
export class ConflictDetector {
  readonly #dorkHome: string;
  readonly #adapterManager: AdapterManager;

  /**
   * Construct a detector bound to a specific dorkHome and adapter manager.
   *
   * @param dorkHome - Resolved DorkOS data directory (no fallback chain).
   * @param adapterManager - Adapter manager — used to read current adapters.
   */
  constructor(dorkHome: string, adapterManager: AdapterManager) {
    this.#dorkHome = dorkHome;
    this.#adapterManager = adapterManager;
  }

  /**
   * Detect every collision between the staged package and the active
   * scope. Returns an empty array on a clean state.
   *
   * The rules:
   *
   * 1. Package name — installed plugin/agent directory with the same name.
   * 2. Slot — staged extension binds same `slot` + `priority` as installed.
   * 3. Skill name — staged SKILL.md `name` matches an installed one.
   *    (Tasks share this rule because foundation only ships SKILL.md; a
   *    separate task manifest does not exist yet.)
   * 4. Cron — staged task SKILL.md shares the same minute field as
   *    an installed one (string compare; no cron parsing in v1).
   * 5. Adapter id — adapter package whose `adapterType` matches an
   *    installed adapter `id` from {@link AdapterManager.listAdapters}.
   * 6. (Task name collapses into rule 3 — see above.)
   * 7. Extension scope — agent-scoped install of an extension-bearing package
   *    (warning: extension enable state is global, so it affects all agents).
   * 8. Skipped skill — on a harness that keys skills by name, a package skill
   *    named like the person's own or another package's is not added (warning).
   *
   * @param ctx - Detection context (staged path, manifest, scope roots).
   * @returns A list of {@link ConflictReport}s, possibly empty.
   */
  async detect(ctx: ConflictDetectionContext): Promise<ConflictReport[]> {
    const reports: ConflictReport[] = [];
    // Agent-local packages live under `${projectPath}/.dork/<root>/<name>` (see
    // installed-scanner `localRoot`), so the scope root for a project install is
    // `${projectPath}/.dork`, not `${projectPath}`. Global installs already resolve
    // against `dorkHome`, which IS the `.dork` directory — no `.dork` suffix there.
    const scopeRoot = ctx.projectPath ? projectScopeRoot(ctx.projectPath) : this.#dorkHome;

    const stagedExtensions = ctx.omitApps
      ? []
      : await this.#readPackageExtensions(ctx.packagePath, ctx.manifest.name);
    const stagedSkills = await this.#readPackageSkills(ctx.packagePath, ctx.manifest.name);

    // A package's own already-installed artifacts must not conflict with
    // itself on reinstall — the gate runs before the transaction moves the old
    // install aside, so its skills, extensions and adapters are still on disk.
    // Filter them out of every self-comparison so reinstall never dead-ends.
    const foreignExtensions = dropSelfInstall(
      await this.#readInstalledExtensions(scopeRoot),
      ctx.manifest
    );
    const foreignSkills = dropSelfInstall(await this.#readInstalledSkills(scopeRoot), ctx.manifest);

    reports.push(...(await this.#detectPackageNameConflict(ctx, scopeRoot)));
    reports.push(...this.#detectSlotConflicts(stagedExtensions, foreignExtensions));
    reports.push(...this.#detectSkillNameConflicts(stagedSkills, foreignSkills));
    reports.push(...this.#detectCronConflicts(stagedSkills, foreignSkills));
    reports.push(...(await this.#detectAdapterIdConflict(ctx)));
    reports.push(...this.#detectAgentScopeExtensionWarning(ctx, stagedExtensions));
    reports.push(...this.#detectSkippedPackageSkills(ctx));

    return reports;
  }

  /**
   * Rule 8 — a skill a by-name harness would let this package swap in for a
   * skill of the same name (DOR-4387). OpenCode keeps one of two same-name
   * skills, so the harness plan leaves the package's skill out, and the person
   * is told here, before confirming. A `warning`: the install is safe, the
   * skill is just not added. Project installs only; a preview that cannot be
   * computed says nothing, because the plan enforces the skip either way.
   *
   * @param ctx - Detection context; only project installs are previewed.
   * @returns One warning per skill the install would leave out.
   */
  #detectSkippedPackageSkills(ctx: ConflictDetectionContext): ConflictReport[] {
    if (!ctx.projectPath) return [];
    let skips: SkippedPackageSkill[];
    try {
      skips = previewPackageSkillSkips({
        repoRoot: ctx.projectPath,
        packageName: ctx.manifest.name,
        packageDir: ctx.packagePath,
        packageType: ctx.manifest.type,
        userSkills: projectUserSkills(resolveDorkHome()),
      });
    } catch {
      return [];
    }
    return skips.map((skip) => ({
      level: 'warning' as const,
      type: 'skill-name' as const,
      description: skippedSkillDescription(skip, ctx.manifest.name),
      conflictingPackage: skip.package,
    }));
  }

  /**
   * Rule 7 — agent-scoped install of an extension-bearing package. Extension
   * enable/disable state is global in DorkOS (there is no per-agent dimension),
   * so installing a package that ships extensions to a single agent still
   * affects every agent, and uninstalling it from one agent disables those
   * extensions everywhere. This is a non-blocking `warning`: scoping the
   * install is legitimate, but the cross-agent blast radius should be visible
   * before the user confirms. Global installs never trigger it — there is no
   * surprise when a global package enables global extensions.
   *
   * @param ctx - Detection context; a set `projectPath` marks an agent-local install.
   * @param stagedExtensions - Extensions the staged package ships (already scanned).
   * @returns A single warning when the install is agent-scoped and ships at
   *   least one extension, otherwise an empty array.
   */
  #detectAgentScopeExtensionWarning(
    ctx: ConflictDetectionContext,
    stagedExtensions: ExtensionRecord[]
  ): ConflictReport[] {
    if (!ctx.projectPath || stagedExtensions.length === 0) return [];
    return [
      {
        level: 'warning',
        type: 'extension-scope',
        description: `This package's extensions are enabled globally — they will affect all agents, and uninstalling from one agent disables them everywhere.`,
        conflictingPackage: ctx.manifest.name,
      },
    ];
  }

  /**
   * Rule 1 — package name. A package installs into a single slot at
   * `${scope}/<root>/<name>` (`agents/` for agents, `plugins/` for everything
   * else). An existing directory at that slot is the SAME package being
   * reinstalled — the directory name IS the package name — not a collision with
   * a different package. Since ADR-0304 made overwrite installs atomic and safe,
   * this is a non-blocking `warning` (a reinstall note), not an `error` that
   * would dead-end the install. Two further non-blocking warnings follow: a
   * same-name package of a DIFFERENT type in the OTHER root (which would
   * silently coexist), and an agent-local install shadowing a global package.
   */
  async #detectPackageNameConflict(
    ctx: ConflictDetectionContext,
    scopeRoot: string
  ): Promise<ConflictReport[]> {
    const installRoot = installRootDirForType(ctx.manifest.type);
    const targetPath = join(scopeRoot, installRoot, ctx.manifest.name);
    if (await hasPackageIdentity(targetPath)) {
      return [
        {
          level: 'warning',
          type: 'package-name',
          description: `Reinstalling — the existing "${ctx.manifest.name}" at this scope will be replaced.`,
          conflictingPackage: ctx.manifest.name,
        },
      ];
    }

    // Cross-type warning: a same-name package of a DIFFERENT type occupies one
    // of the OTHER roots (`agents/`, `plugins/`, `shapes/`). The install won't
    // overwrite it (it lands in this type's slot), so both silently coexist —
    // the scanner then emits duplicates and an uninstall can never reach the
    // shadowed slot. Surface it as a non-blocking warning so the collision isn't
    // invisible.
    for (const otherRoot of INSTALL_ROOT_DIRS) {
      if (otherRoot === installRoot) continue;
      const otherTypePath = join(scopeRoot, otherRoot, ctx.manifest.name);
      if (await hasPackageIdentity(otherTypePath)) {
        return [
          {
            level: 'warning',
            type: 'package-name',
            description: `A different package named "${ctx.manifest.name}" is already installed under "${otherRoot}/". Installing this one under "${installRoot}/" will leave both in place.`,
            conflictingPackage: ctx.manifest.name,
          },
        ];
      }
    }

    // Cross-scope warning: agent-local install shadowing a global package
    if (ctx.projectPath) {
      const globalCandidates = INSTALL_ROOT_DIRS.map((root) =>
        join(this.#dorkHome, root, ctx.manifest.name)
      );
      for (const candidate of globalCandidates) {
        if (await hasPackageIdentity(candidate)) {
          return [
            {
              level: 'warning',
              type: 'package-name',
              description: `Package "${ctx.manifest.name}" is installed globally. The agent-local version will override it for this agent.`,
              conflictingPackage: ctx.manifest.name,
            },
          ];
        }
      }
    }

    return [];
  }

  /**
   * Rule 2 — UI slot collisions at identical `slot` + `priority`.
   * Warning, because last-installed wins (ideation decision #6).
   */
  #detectSlotConflicts(staged: ExtensionRecord[], installed: ExtensionRecord[]): ConflictReport[] {
    const reports: ConflictReport[] = [];
    for (const stagedExt of staged) {
      for (const stagedBinding of stagedExt.bindings) {
        reports.push(...findSlotCollisions(stagedBinding, installed));
      }
    }
    return reports;
  }

  /**
   * Rule 3 — skill (and task) name collisions. Errors because two
   * SKILL.md files with the same `name` cannot coexist at the same scope.
   */
  #detectSkillNameConflicts(staged: SkillRecord[], installed: SkillRecord[]): ConflictReport[] {
    const reports: ConflictReport[] = [];
    for (const stagedSkill of staged) {
      const collision = installed.find((s) => s.skillName === stagedSkill.skillName);
      if (collision) {
        reports.push({
          level: 'error',
          type: 'skill-name',
          description: `A skill named "${stagedSkill.skillName}" is already installed by package "${collision.packageName}".`,
          conflictingPackage: collision.packageName,
        });
      }
    }
    return reports;
  }

  /**
   * Rule 4 — cron collisions. Heuristic: two tasks whose cron expressions
   * share the same minute field (first whitespace-delimited token) are
   * flagged. No cron AST parsing in v1.
   */
  #detectCronConflicts(staged: SkillRecord[], installed: SkillRecord[]): ConflictReport[] {
    const reports: ConflictReport[] = [];
    for (const stagedSkill of staged) {
      const stagedMinute = extractMinuteField(stagedSkill.cron);
      if (stagedMinute === null) continue;
      for (const installedSkill of installed) {
        const installedMinute = extractMinuteField(installedSkill.cron);
        if (installedMinute === null) continue;
        if (stagedMinute === installedMinute) {
          reports.push({
            level: 'warning',
            type: 'cron-collision',
            description: `Task "${stagedSkill.skillName}" shares its cron minute field "${stagedMinute}" with task "${installedSkill.skillName}" from package "${installedSkill.packageName}".`,
            conflictingPackage: installedSkill.packageName,
          });
        }
      }
    }
    return reports;
  }

  /**
   * Rule 5 — adapter id and type collisions. Only runs for adapter packages.
   * First, a saved entry already using the package name as its id, when no
   * package of that name is installed: the person's own connection, which the
   * install cannot replace (DOR-2607). Then the type check: the
   * staged `adapterType` is compared against the `type` field of every
   * adapter currently registered with {@link AdapterManager.listAdapters}.
   *
   * The install flow registers adapters via `addAdapter(adapterType, name, ...)`,
   * which stores the package name on `config.id` and the adapter family on
   * `config.type`. So the collision check has to compare against
   * `entry.config.type` — comparing against `entry.config.id` would only
   * fire when a package happened to be named after its adapter family,
   * which is the exception, not the rule.
   */
  async #detectAdapterIdConflict(ctx: ConflictDetectionContext): Promise<ConflictReport[]> {
    if (ctx.manifest.type !== 'adapter') return [];
    const name = ctx.manifest.name;
    const installed = this.#adapterManager.listAdapters();

    // The install saves its entry under `config.id === packageName`, and
    // `addAdapter` refuses an id already saved. When no package of this name is
    // installed, an entry with that id is the person's own connection, not a
    // reinstall of this package, so the install would fail at its last step
    // (DOR-2607). Say so in the preview, before anything is written.
    const sameId = installed.find((entry) => entry.config.id === name);
    if (sameId) {
      const packageRoot = join(this.#dorkHome, installRootDirForType('adapter'), name);
      if (!(await hasPackageIdentity(packageRoot))) {
        return [
          {
            level: 'error',
            type: 'adapter-id',
            description: `You already have a connection named "${name}". Remove or rename it, then install again.`,
          },
        ];
      }
    }

    const stagedType = ctx.manifest.adapterType;
    const collision = installed.find((entry) => entry.config.type === stagedType);
    if (!collision) return [];
    // The colliding entry is this very package's own, installed at its path: a
    // reinstall of its own adapter, not a collision with a different package,
    // so skip it (mirrors the skill-name self-comparison filter above).
    if (collision.config.id === name) return [];
    return [
      {
        level: 'error',
        type: 'adapter-id',
        description: `An adapter of type "${stagedType}" is already configured (installed package: "${collision.config.id}").`,
        conflictingPackage: collision.config.id,
      },
    ];
  }

  /**
   * Walk every installed package in every install root under `scopeRoot`
   * (`plugins/`, `agents/`, `shapes/` — see {@link installRootsUnder}) and read
   * each `.dork/extensions/*\/extension.json`. Malformed JSON is silently
   * skipped — the detector is best-effort, not a validator.
   *
   * Reading only `plugins/` here was an instance of the hardcoded-root pattern
   * DOR-994 removed elsewhere, and it hid real collisions: a Shape installs
   * under `shapes/` and {@link ShapeInstallFlow} compiles every inline
   * extension it bundles, so a plugins-only read could never see one
   * (DOR-1776). `services/tasks/task-file-update.ts` was the last holdout and
   * reads the same roots as of DOR-1789, but asks a different question of them,
   * because it decides whether DorkOS may WRITE rather than what to warn about.
   * It ORs three limbs: location alone under `plugins/` and `shapes/`; location
   * under `agents/` PLUS an install marker on the directory the file sits in, so
   * a hand-made agent's own skill is never claimed; and a direct marker probe of
   * the owning agent's directory from `meshCore.getProjectPath`, which is the
   * only limb that reaches a project-scoped agent package. See
   * `contributing/marketplace-installs.md` §7.
   */
  async #readInstalledExtensions(scopeRoot: string): Promise<Installed<ExtensionRecord>[]> {
    const records: Installed<ExtensionRecord>[] = [];
    for (const { packageRoot, packageName, kind } of await listInstalledPackages(scopeRoot)) {
      const found = await this.#readPackageExtensions(packageRoot, packageName);
      records.push(...found.map((record) => ({ ...record, kind })));
    }
    return records;
  }

  /**
   * Walk every installed package in every install root under `scopeRoot`
   * (`plugins/`, `agents/`, `shapes/`) and read `.dork/tasks/**\/SKILL.md` for
   * each. Returns one record per SKILL.md. Widened from a plugins-only read for
   * the same reason as {@link ConflictDetector.readInstalledExtensions}
   * (DOR-1776).
   */
  async #readInstalledSkills(scopeRoot: string): Promise<Installed<SkillRecord>[]> {
    const records: Installed<SkillRecord>[] = [];
    for (const { packageRoot, packageName, kind } of await listInstalledPackages(scopeRoot)) {
      const found = await this.#readPackageSkills(packageRoot, packageName);
      records.push(...found.map((record) => ({ ...record, kind })));
    }
    return records;
  }

  /**
   * Read every `extension.json` under `${packageRoot}/.dork/extensions/*`.
   * Slot bindings without numeric `priority` are coerced to `0`.
   */
  async #readPackageExtensions(
    packageRoot: string,
    packageName: string
  ): Promise<ExtensionRecord[]> {
    const extensionsDir = join(packageRoot, '.dork', 'extensions');
    const extensionIds = await listSubdirectories(extensionsDir);
    const records: ExtensionRecord[] = [];
    for (const extensionId of extensionIds) {
      const bindings = await readSlotBindings(
        packageRoot,
        join('.dork', 'extensions', extensionId, 'extension.json')
      );
      records.push({ packageName, extensionId, bindings });
    }
    return records;
  }

  /**
   * Read every `SKILL.md` under `${packageRoot}/.dork/tasks/*`. Returns
   * one record per skill, with the cron field (if any) extracted from
   * the parsed frontmatter.
   */
  async #readPackageSkills(packageRoot: string, packageName: string): Promise<SkillRecord[]> {
    const tasksDir = join(packageRoot, '.dork', 'tasks');
    const skillNames = await listSubdirectories(tasksDir);
    const records: SkillRecord[] = [];
    for (const skillName of skillNames) {
      const cron = await readSkillCron(packageRoot, join('.dork', 'tasks', skillName, 'SKILL.md'));
      if (cron === undefined) continue;
      records.push({ packageName, skillName, cron });
    }
    return records;
  }
}

/**
 * Best-effort directory listing. Returns `[]` when the path is missing
 * or unreadable so the detector keeps running on partial filesystems.
 */
async function listSubdirectories(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

/**
 * List package directories under an install root, skipping the install
 * engine's own siblings (`<name>.dorkos-bak-<timestamp>-<uuid>`, DOR-175). A
 * backup is a byte-for-byte copy of a previous installation carrying the
 * same skills and extensions, so without this skip the detector would raise
 * phantom conflicts — including a blocking `skill-name` error against a
 * package's own crash-left backup on reinstall.
 */
async function listInstalledPackageNames(installRoot: string): Promise<string[]> {
  const names = await listSubdirectories(installRoot);
  return names.filter((name) => !isInstallSiblingName(name));
}

/** One installed package located on disk: its absolute root, name, and root kind. */
interface InstalledPackageLocation {
  /** Absolute directory of the installed package. */
  packageRoot: string;
  /** Package name — the directory's own name under its install root. */
  packageName: string;
  /** Which install root it was found in — half of its {@link installKey}. */
  kind: InstallRootDir;
}

/**
 * Enumerate every installed package under a scope root, across every install
 * root {@link installRootsUnder} knows about. Roots that do not exist in this
 * scope yield nothing (a `dorkHome` with no Shapes simply has no `shapes/`),
 * which is what lets one walker serve both the global and project scopes.
 *
 * Two same-named packages in different roots are genuinely different packages
 * (see {@link installKey}), so both are returned rather than deduplicated, and
 * each carries the `kind` that tells them apart.
 *
 * Note that these roots are **not** exclusively the marketplace's. `agents/`
 * holds every agent DorkOS creates (`lib/agents-home.ts`), whether it came from
 * a marketplace package or from the New Agent flow, and installed agent
 * packages land among them. So a directory found here is an installed *thing*
 * that may collide, not necessarily an installed *package* — which is exactly
 * what the detector wants, since a hand-made agent's bundled skill collides
 * with an incoming package's just as hard as a marketplace one's would.
 */
async function listInstalledPackages(scopeRoot: string): Promise<InstalledPackageLocation[]> {
  const locations: InstalledPackageLocation[] = [];
  for (const { kind, dir } of installRootsUnder(scopeRoot)) {
    for (const packageName of await listInstalledPackageNames(dir)) {
      locations.push({ packageRoot: join(dir, packageName), packageName, kind });
    }
  }
  return locations;
}

/**
 * Drop the staged package's own already-installed copy from a set of installed
 * records, so a reinstall never conflicts with itself. The gate runs before the
 * transaction moves the old install aside, so every artifact of the previous
 * version is still on disk.
 *
 * Identity is {@link installKey} — install root **plus** name — never the name
 * alone. An installed `agents/flow` and an incoming `plugins/flow` are two
 * different packages the detector deliberately lets coexist, so a name-only
 * filter would suppress a real collision between them; and the same package
 * reinstalled always targets the root its type maps to, so root-plus-name still
 * recognises every genuine reinstall.
 *
 * @param records - Installed records read from this scope's install roots.
 * @param manifest - The staged package's manifest, whose type fixes the root it
 *   will install into.
 * @returns Every record that belongs to some other installation.
 */
function dropSelfInstall<T extends { kind: InstallRootDir; packageName: string }>(
  records: T[],
  manifest: MarketplacePackageManifest
): T[] {
  const selfKey = installKey(installRootDirForType(manifest.type), manifest.name);
  return records.filter((record) => installKey(record.kind, record.packageName) !== selfKey);
}

/**
 * Read an `extension.json` and pull `.slots[]` entries. Coerces non-numeric
 * priority to `0` and silently drops malformed entries. The file is read
 * inside the package, never through a symbolic link (DOR-2319).
 *
 * @param packageRoot - The package root.
 * @param manifestPath - The `extension.json`, relative to `packageRoot`.
 */
async function readSlotBindings(packageRoot: string, manifestPath: string): Promise<SlotBinding[]> {
  let raw: string;
  try {
    raw = await readPackageFileWithin(
      packageRoot,
      manifestPath,
      PACKAGE_TEXT_MAX_BYTES,
      "The extension's extension.json"
    );
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const slots = (parsed as { slots?: unknown }).slots;
  if (!Array.isArray(slots)) return [];
  const bindings: SlotBinding[] = [];
  for (const entry of slots) {
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as { slot?: unknown; priority?: unknown };
    if (typeof candidate.slot !== 'string') continue;
    const priority = typeof candidate.priority === 'number' ? candidate.priority : 0;
    bindings.push({ slot: candidate.slot, priority });
  }
  return bindings;
}

/**
 * Read a SKILL.md file and return its `cron` frontmatter field. Returns
 * `null` when the file exists but has no cron, and `undefined` when the
 * file is missing or unreadable (so callers can skip the record entirely).
 */
async function readSkillCron(
  packageRoot: string,
  skillPath: string
): Promise<string | null | undefined> {
  let raw: string;
  try {
    // Inside the package, never through a link out of it (DOR-2319).
    raw = await readPackageFileWithin(
      packageRoot,
      skillPath,
      PACKAGE_TEXT_MAX_BYTES,
      'The SKILL.md'
    );
  } catch {
    return undefined;
  }
  let data: Record<string, unknown>;
  try {
    data = parseFrontmatter(raw).data;
  } catch {
    return null;
  }
  const cron = data.cron;
  return typeof cron === 'string' && cron.length > 0 ? cron : null;
}

/**
 * The install-screen line for one skipped skill (rule 8).
 *
 * @param skip - the skip the harness preview reported.
 * @param installing - the package being installed.
 */
function skippedSkillDescription(skip: SkippedPackageSkill, installing: string): string {
  // A package chose this name: clip it to OpenCode's documented 64 characters.
  const name = skip.name.length > 64 ? `${skip.name.slice(0, 64)}…` : skip.name;
  if (skip.package !== installing) {
    return `"${name}" from ${skip.package} stops loading. This package's skill has its name.`;
  }
  switch (skip.winner.kind) {
    case 'own':
      return `"${name}" won't be added. Your own skill has this name; OpenCode keeps one.`;
    case 'package':
      return `"${name}" won't be added. ${skip.winner.projection} has this name; OpenCode keeps one.`;
    case 'unreadable':
      return `Skill folder "${skip.skill}" won't be added: DorkOS couldn't read its name.`;
  }
}

/**
 * Extract the minute field (first whitespace-delimited token) from a cron
 * expression. Returns `null` for empty/missing input.
 */
function extractMinuteField(cron: string | null): string | null {
  if (!cron) return null;
  const trimmed = cron.trim();
  if (!trimmed) return null;
  const minute = trimmed.split(/\s+/)[0];
  return minute ?? null;
}

/**
 * Find every installed extension that binds the same slot at the same
 * priority as `stagedBinding`. Extracted to keep
 * {@link ConflictDetector.detectSlotConflicts} below the nesting budget.
 */
function findSlotCollisions(
  stagedBinding: SlotBinding,
  installed: ExtensionRecord[]
): ConflictReport[] {
  const reports: ConflictReport[] = [];
  for (const installedExt of installed) {
    const collides = installedExt.bindings.some(
      (b) => b.slot === stagedBinding.slot && b.priority === stagedBinding.priority
    );
    if (!collides) continue;
    reports.push({
      level: 'warning',
      type: 'slot',
      description: `Slot "${stagedBinding.slot}" at priority ${stagedBinding.priority} is already bound by package "${installedExt.packageName}". Last-installed wins.`,
      conflictingPackage: installedExt.packageName,
    });
  }
  return reports;
}
