/**
 * Shared types for the marketplace install service. Consumed by the source
 * manager, cache, resolver, permission preview builder, conflict detector,
 * transaction engine, and every install/uninstall/update flow.
 *
 * @module services/marketplace/types
 */
import type { CreateAgentOptions } from '@dorkos/shared/mesh-schemas';
import type {
  MarketplacePackageManifest,
  PackageType,
  ShapePackageManifest,
  SourceKey,
} from '@dorkos/marketplace';
import type { ApprovalCarry, PersonCardYes } from './flows/approval-carry.js';
import type { NpmDependency } from './lib/npm-dependencies.js';
import type { DisclosedEffects } from './preview/disclosed-effects.js';
import type { NeedsNewerDorkos } from './installer/errors.js';
import type { PackageFileNotice } from '@dorkos/shared/marketplace-schemas';
import type { InstalledFiles, RecordSource } from './lib/records/installed-files.js';

/**
 * Describes a package install, uninstall or applied update that just succeeded,
 * passed to {@link NotifyPluginsChanged}.
 */
export interface PluginsChangedContext {
  /** The project root the change targeted, or `undefined` for a global change. */
  projectPath?: string;
  /** The RESOLVED manifest name of the package, never the raw install identifier. */
  packageName: string;
  /** Whether the change was an install (applied updates count) or an uninstall. */
  action: 'install' | 'uninstall';
}

/**
 * The post-change notification every surface that mutates installed packages
 * must fire after a successful mutation: it refreshes the Claude runtime's plugin
 * list for the project and runs Harness Sync auto-projection (GAP-4). Built once
 * in `index.ts` and required by both the HTTP router and the marketplace MCP
 * tools, so no surface can install a plugin without setting it up.
 *
 * Fire-and-forget: the implementation never throws and never makes the caller wait.
 */
export type NotifyPluginsChanged = (ctx: PluginsChangedContext) => void;

/**
 * How much a scheduled job may do on its own once it fires.
 *
 * Derived from the Shape manifest's own schedule schema
 * (`SCHEDULE_PERMISSION_MODES` in `@dorkos/marketplace`) so a mode added
 * there is picked up here without a second list to keep in sync. Task
 * SKILL.md files (`.dork/tasks/<name>/SKILL.md`) declare a narrower set
 * (`acceptEdits` | `bypassPermissions`) that is a subset of these.
 */
export type SchedulePermissionMode = ShapePackageManifest['schedules'][number]['permissionMode'];

/**
 * A shell hook a package registers with the harness. `command` is the literal
 * string that will run, verbatim as the package authored it — the preview must
 * never paraphrase it.
 */
export interface PreviewHook {
  /** Harness event the hook fires on (e.g. `PreToolUse`, `Stop`). */
  event: string;
  /** Optional tool/event matcher the hook narrows to. */
  matcher?: string;
  /** The literal shell command the hook runs. */
  command: string;
  /**
   * The skill or command file whose frontmatter declares this hook, when it is
   * one: Claude Code registers such a hook while that skill is in use.
   * Absent for a plugin-wide hook.
   */
  source?: string;
}

/**
 * The tools a skill or command lets the agent use without asking
 * (`allowed-tools` in its frontmatter). A skill is invoked by the model on the
 * strength of its description, so this is permission the package grants itself.
 */
export interface PreviewSkillTools {
  /** Package-relative path of the skill or command file. */
  source: string;
  /** The skill's name, from its frontmatter or its location. */
  skill: string;
  /** Each allowed-tools entry, verbatim. */
  tools: string[];
  /**
   * Its own `metadata.allowed-tools-reason`, on one line and cut short
   * (DOR-3059). The package's words, shown as such. Bound into an approval
   * with the tools, so the approval card shows what the person agreed to.
   */
  reason?: string;
}

/**
 * A shell command a skill's, command's, agent's or output style's TEXT runs
 * when it is used (DOR-2327):
 * `` !`cmd` `` or a fenced block whose info string is `!`. Claude Code runs it
 * while it renders the skill, before the model sees it; OpenCode runs the
 * inline form in the command wrappers Harness Sync writes for it.
 */
export interface PreviewSkillCommand {
  /** Package-relative path of the skill or command file. */
  source: string;
  /** The skill's name, from its frontmatter or its location. */
  skill: string;
  /** `inline` for `` !`cmd` ``, `block` for a ```` ```! ```` block. */
  form: 'inline' | 'block';
  /** The command exactly as written. */
  command: string;
  /**
   * Whether it names a placeholder (`$ARGUMENTS`, `$1`, a named `$name`) that
   * Claude Code and OpenCode fill with the text typed after the command BEFORE
   * running it, so what it runs depends on that text.
   */
  usesArguments: boolean;
}

/**
 * A hook declaration the package ships that could not be read.
 *
 * Surfaced as its own preview field rather than folded into `hooks`: a package
 * that declares hooks we cannot parse is a worse signal than a package with no
 * hooks, and silently returning an empty list would render the two identical.
 */
export interface UnreadablePreviewHook {
  /** Package-relative path of the unreadable declaration (e.g. `hooks/hooks.json`). */
  path: string;
  /** Set when a single event entry is malformed; absent when the whole file is. */
  event?: string;
}

/**
 * A scheduled job the package will create, and how much it may do unattended.
 *
 * Both declaration sites land here: a package's `.dork/tasks/<name>/SKILL.md`
 * files and a Shape manifest's `schedules[]`. The person reading the preview
 * cares that a job will run on a timer, not which file declared it.
 */
export interface PreviewSchedule {
  /** Job name as declared by the package. */
  name: string;
  /** Cron expression, or `null` when the job only runs when asked. */
  cron: string | null;
  /** How much the job may do without a human in the loop. */
  permissionMode: SchedulePermissionMode;
  /**
   * Whether the package ASKED for the job to be switched on — its declared
   * intent, never a promise about what happens.
   *
   * `true` here does not mean the job starts running: every packaged schedule
   * reaches its row through `upsertFromFile` with `source: 'discovery'`, and
   * `resolveFileArmStatus` parks every first sighting at `pending_approval`
   * whatever this says (ADR `260823-200726`). Shapes additionally create a
   * schedule disabled when its agent is missing at apply time, which the preview
   * cannot know in advance — so this is always the more permissive of the
   * possible outcomes, and user-facing copy must describe it as a request
   * (`describeScheduleArrival` in `@dorkos/shared/marketplace-schemas`).
   */
  startsEnabled: boolean;
}

/**
 * A configured marketplace source — a remote location (Git URL or
 * marketplace.json URL) that the user has registered as a place to discover
 * and install packages from.
 */
export interface MarketplaceSource {
  /** User-chosen identifier (e.g., "dorkos-community") */
  name: string;
  /** Git URL or marketplace JSON URL */
  source: string;
  /** Whether this source is enabled */
  enabled: boolean;
  /** When this source was added */
  addedAt: string;
}

/**
 * A request to install a marketplace package, captured before resolution
 * and permission preview. Mirrors the CLI/HTTP install surface.
 */
export interface InstallRequest {
  /** Package name, supported shorthand, or local package path to install. */
  name: string;
  /** Optional marketplace identifier (e.g., "dorkos-community"); omit for a local path. */
  marketplace?: string;
  /** Explicit source URL overriding marketplace lookup; local paths belong in `name`. */
  source?: string;
  /** Force reinstall even if same version is present */
  force?: boolean;
  /** Skip permission preview confirmation (for non-interactive use) */
  yes?: boolean;
  /** Project path for project-local installs (defaults to global) */
  projectPath?: string;
  /**
   * The executable content a person's approval was bound to, for callers that
   * hold one (DOR-647).
   *
   * `install()` resolves the package a SECOND time, so this is what it checks its
   * own resolve against before writing anything: an approval covering `echo hi`
   * must not install a package that now declares `curl … | sh`. Absent for the CLI
   * and the app route, which resolve once and install what they resolved —
   * there is no earlier disclosure for them to be inconsistent with.
   *
   * Deliberately NOT part of `InstallRequestBodySchema`: it is a server-internal
   * hand-off from the approval gate to the installer, and a value an HTTP caller
   * could set would be a value an HTTP caller could set to `null`.
   */
  approvedDisclosure?: DisclosedEffects | null;
  /**
   * `update()` only: the exact install root to replace — the installation an
   * update check resolved. Without it, `update()` finds its target by name,
   * first root wins, so a plugin and an agent of one name would resolve to the
   * plugin whichever the check was about. Server-internal, like
   * `approvedDisclosure`: no HTTP body schema carries it.
   */
  installRoot?: string;
  /**
   * The installer's hand-off to the flows so an install keeps the person's
   * files (DOR-2245): where the package came from, for the installed-files
   * record, and how to rebuild the record of an install made before records
   * existed. Server-internal: set by `MarketplaceInstaller.install()` only.
   */
  ownership?: InstallOwnershipContext;
  /**
   * The content hash of the package as its preview fetched it
   * (`lib/content-hash.ts`, DOR-2306). `install()` refuses a staged copy that
   * hashes differently, for every package type, before writing anything
   * (DOR-2325): the preview and the install are two fetches, and a source that
   * served something else to the second is not what was shown or decided on.
   * Server-internal: the agents route sets it from what the app sent back, and
   * an untrusted caller's install (`POST /packages/:name/install`,
   * `marketplace_install`) from its own preview.
   */
  approvedContentHash?: string;
  /**
   * The package type the preview fetched (DOR-2325). `install()` refuses a
   * staged package of another type before writing anything: the type decides
   * where it lands and whether a card was needed, so a source that previews as
   * a plugin and installs as an agent package is refused. Server-internal, set
   * beside {@link approvedContentHash}.
   */
  approvedPackageType?: PackageType;
  /**
   * A person's install only (DOR-4978): whether the package that resolved is the one their
   * "Confirm it's you" hold was bound to. `install()` refuses one that is not, before writing
   * anything. Unlike {@link approvedContentHash} it approves nothing: the hash a person says
   * they were shown is still what consent is recorded from. Server-internal; a function, so no
   * request body can stand in for one.
   */
  stillAsHeld?: (contentHash: string | undefined, packageType: PackageType) => boolean;
  /**
   * Plugin updates only (DOR-4987): which mini app approvals the update may
   * move to the files it lands, planned by `installer/update.ts` before the
   * uninstall half for an update held to {@link approvedContentHash}. The
   * plugin flow uses it only when it is a real {@link ApprovalCarry} for the
   * folder it installs into, so no request body can stand in for one.
   * Server-internal.
   */
  approvalCarry?: ApprovalCarry;
  /**
   * Updates and undos only (DOR-5660): set when a person said yes on this
   * update's own card, never for a caller that skipped the card. Only then
   * does {@link approvalCarry} get planned; without it the update installs
   * and its mini apps ask in Activity. Honoured only as a real
   * {@link PersonCardYes}, so no request body can stand in for one.
   * Server-internal.
   */
  cardYes?: PersonCardYes;
  /**
   * Agent packages only (DOR-2325): the identity a person chose for the agent
   * in the app's creation flow, applied as the agent is created in the
   * package's install folder. Server-internal, set by the agents route.
   */
  agentIdentity?: AgentInstallIdentity;
}

/** See {@link InstallRequest.agentIdentity}. */
export type AgentInstallIdentity = Pick<
  CreateAgentOptions,
  'displayName' | 'icon' | 'color' | 'persona' | 'runtime' | 'capabilities' | 'model' | 'effort'
>;

/** See {@link InstallRequest.ownership}. */
export interface InstallOwnershipContext {
  /** Where the package came from. */
  source?: RecordSource;
  /** Rebuild a legacy install's record; `null` when none can be rebuilt. */
  rebuildLegacy?: (liveRoot: string, stagedTree: string) => Promise<InstalledFiles | null>;
  /**
   * Finish the staged tree before its installed-files record is computed, so
   * the record holds every file as installed (DOR-2318: `skillRef` schedules).
   */
  prepareStaged?: (stagingDir: string) => Promise<void>;
  /** Told the record the install wrote into its staged tree (DOR-4015). */
  onRecorded?: (record: InstalledFiles) => void;
}

/**
 * A preview of every effect a package install will have — file changes,
 * extension registrations, shell hooks, scheduled jobs, secrets requested,
 * external hosts contacted, dependencies, and conflicts. Surfaced to the user
 * before any disk mutation.
 */
/**
 * Where an extension in a package runs and what it may reach (DOR-2686):
 * `in-process` is inside DorkOS with full access, and its lists are empty;
 * `subprocess` is limited to them.
 */
export interface PreviewExtensionIsolation {
  /** Where its server half runs. */
  runtime: 'in-process' | 'subprocess';
  /** Hosts it may connect to (`allow.net`). */
  net: string[];
  /** Programs it may start (`allow.run`), as declared. */
  run: string[];
  /** Whether it may message agents and start agent sessions (`allow.agents`). */
  agents: boolean;
}

/** One extension a package will register. */
export interface PreviewExtension {
  /** Its id (its folder name under `.dork/extensions`). */
  id: string;
  /** The slots its manifest says it contributes to. */
  slots: string[];
  /**
   * Where it runs and what it may reach. Always set by the preview builder;
   * optional only so a preview from an older server still reads.
   */
  isolation?: PreviewExtensionIsolation;
  /**
   * Whether it has a server half (a server entry or a data proxy). Without
   * one it is screens only, which run sealed off in their own frame.
   * Optional only so a preview from an older server still reads.
   */
  hasServer?: boolean;
  /** Secrets declared by this app, without their values. Absent on older previews. */
  secrets?: { key: string; required: boolean; description?: string }[];
}

/**
 * A project install that leaves the package's apps out (DOR-3539), and how its
 * version compares with the install for all agents, which carries them.
 */
export interface AppsLeftOut {
  /** The version this install puts in the project. */
  version: string;
  /** The version installed for all agents, or null when there is none. */
  sharedVersion: string | null;
  /** One plain sentence for the person; empty when the two versions match. */
  description: string;
}

export interface PermissionPreview {
  /** What will be created on disk */
  fileChanges: { path: string; action: 'create' | 'modify' | 'delete' }[];
  /** Extensions that will be registered, and where each runs */
  extensions: PreviewExtension[];
  /** Shell hooks the package registers with the harness, commands verbatim */
  hooks: PreviewHook[];
  /** Hook declarations the package ships that could not be read */
  unreadableHooks: UnreadablePreviewHook[];
  /** MCP servers the package starts, with what each runs */
  mcpServers: PreviewMcpServer[];
  /** Language (LSP) servers the package starts, with what each runs */
  lspServers: PreviewLspServer[];
  /** Background monitors the package runs */
  monitors: PreviewMonitor[];
  /** Programs the package puts on the agent's PATH (the runnable files in its `bin/`) */
  executables: string[];
  /** Tools each skill or command lets the agent use without asking */
  skillTools: PreviewSkillTools[];
  /** Shell commands each skill's or command's text runs when it is used */
  skillCommands: PreviewSkillCommand[];
  /** Program declarations (MCP, LSP, monitors) that could not be read */
  unreadableDeclarations: UnreadableDeclaration[];
  /**
   * Shortcuts (symbolic links) in the package, each with a sentence saying it
   * will not be installed: staging drops every link (DOR-2319).
   */
  skippedLinks: { path: string; message: string }[];
  /** Scheduled jobs that will be created, and what each may do unattended */
  schedules: PreviewSchedule[];
  /** Secrets the package will request */
  secrets: { key: string; required: boolean; description?: string }[];
  /**
   * npm libraries the install will download from the registry, read from the
   * `dependencies` map of the package's own `package.json`. Disclosed because
   * the install fetches them over the network before the package ever runs, and
   * a person approving an install deserves to know that in advance (DOR-1341).
   */
  npmDependencies: NpmDependency[];
  /** External hosts the package will contact */
  externalHosts: string[];
  /** Other packages this depends on */
  requires: { type: string; name: string; version?: string; satisfied: boolean }[];
  /** Conflicts with already-installed packages */
  conflicts: ConflictReport[];
  /**
   * Set when this install leaves the package's apps out (DOR-3539): a plugin
   * that keeps its apps for all agents, installed into one project. Says where
   * the apps come from instead. Absent otherwise, and on older previews.
   */
  appsLeftOut?: AppsLeftOut;
}

/**
 * An MCP server a package starts, as Claude Code would launch it. A plugin's
 * servers load into every session the plugin loads in, so a person approving
 * the install has to see what each one runs: the command and its arguments
 * verbatim for a local (`stdio`) server, the address for a remote one.
 */
export interface PreviewMcpServer {
  /** The server's name, the key it is declared under. */
  name: string;
  /** `stdio` for a local command, else the declared remote transport (`http`, `sse`, …). */
  transport: string;
  /** The program a `stdio` server runs, verbatim. */
  command?: string;
  /** Its arguments, verbatim and in order. */
  args?: string[];
  /** The address a remote server is reached at. */
  url?: string;
}

/** A language (LSP) server a package starts, as Claude Code would launch it. */
export interface PreviewLspServer {
  /** The server's name, the key it is declared under. */
  name: string;
  /** The program it runs, verbatim. */
  command: string;
  /** Its arguments, verbatim and in order. */
  args: string[];
}

/** A background monitor a package runs: a command Claude Code keeps running. */
export interface PreviewMonitor {
  /** The monitor's declared name. */
  name: string;
  /** The command it runs, verbatim. */
  command: string;
  /** When it starts (`always`, or `on-skill-invoke:<skill>`), when declared. */
  when?: string;
}

/** Which kind of program a declaration we could not read was for. */
export type UnreadableDeclarationKind = 'mcp-server' | 'lsp-server' | 'monitor';

/**
 * A program declaration the package ships that could not be read, or that
 * points outside the package. Reported for the reason {@link UnreadablePreviewHook}
 * is: "declares something we could not read" must never render as "declares none".
 */
export interface UnreadableDeclaration {
  /** Package-relative path of the declaration (a default file, or where plugin.json points). */
  path: string;
  /** Which kind of program it declares. */
  kind: UnreadableDeclarationKind;
  /** Set when one entry is malformed; absent when the whole declaration is. */
  entry?: string;
}

/**
 * A single conflict detected between an incoming package and the
 * currently-installed set. Errors block install; warnings are surfaced
 * but allow the user to proceed.
 */
export interface ConflictReport {
  level: 'error' | 'warning';
  type:
    | 'package-name'
    | 'slot'
    | 'skill-name'
    | 'task-name'
    | 'cron-collision'
    | 'adapter-id'
    | 'extension-scope';
  description: string;
  conflictingPackage?: string;
}

/**
 * The outcome of a successful install transaction — the resolved package
 * identity, where it landed on disk, the parsed manifest, and any
 * non-fatal warnings raised along the way.
 */
export interface InstallResult {
  ok: boolean;
  packageName: string;
  version: string;
  type: PackageType;
  installPath: string;
  manifest: MarketplacePackageManifest;
  warnings: string[];
  /**
   * Plugin installs only: the digest of the whole install folder as it was
   * staged, taken just before the move into place (`installFolderDigest`).
   * Absent when the staged folder could not be digested. The installer keeps
   * it in a project install's record, where it proves the copy is still what
   * DorkOS put there (spec `flow-multiproject` §9.1).
   */
  installDigest?: string;
  /**
   * The subset of {@link InstallResult.warnings} about the package's npm
   * libraries: install problems (DOR-1341), audit findings (DOR-2395), and
   * the audit's couldn't-check line. Carried separately because the first two
   * outlive the install: the installer persists them to the package's
   * `install-metadata.json` sidecar (never the couldn't-check line,
   * `recordableDependencyWarnings`), and the installed-package view keeps
   * showing them until a reinstall clears them.
   */
  dependencyWarnings?: string[];
  /**
   * What the install did with files the person may have changed (DOR-2245).
   * Each notice is also one plain sentence on {@link InstallResult.warnings}.
   */
  fileNotices?: PackageFileNotice[];
}

/**
 * Looks up the commit a ref points at. Throws on a refused address; may return
 * a placeholder (test it with `isRealCommitSha`). The update flow passes a
 * memoized one, so packages from one repository share a lookup.
 */
export type CommitLookup = (cloneUrl: string, ref: string) => Promise<string>;

/**
 * What installing a package right now would give, as far as
 * `MarketplaceInstaller.resolveLatest` could tell.
 *
 * - `unchanged`: the source, the entry version and the commit all equal what
 *   the install recorded, so nothing was staged.
 * - `resolved`: the package was staged and validated; these are the facts
 *   Claude Code's chain reads a version from (`resolvePackageVersion`).
 * - `unresolved`: the check could not answer, and `reason` says why in words
 *   a person can read.
 */
export type LatestResolution =
  | { kind: 'unchanged' }
  | {
      kind: 'resolved';
      /** The version the staged tree declares (`readDeclaredVersion`). */
      declaredVersion?: string;
      /** The marketplace entry's own `version`. */
      entryVersion?: string;
      /** The commit staging fetched, when it resolved a real one. */
      commitSha?: string;
      /** Where it was fetched from; absent for `file://` sources. */
      sourceKey?: SourceKey;
      /**
       * Set when this version's `minDorkosVersion` is above the running DorkOS
       * (DOR-4254): it can't be installed here, so it is never offered.
       */
      needsNewerDorkos?: NeedsNewerDorkos;
    }
  | { kind: 'unresolved'; reason: string };

/** Options for `MarketplaceInstaller.resolveLatest`. */
export interface ResolveLatestOptions {
  /** What the install's sidecar recorded; every field may be absent on older sidecars. */
  installed: { commitSha?: string; entryVersion?: string; sourceKey?: SourceKey };
  /** How to look up a ref's current commit (memoized by the caller). */
  commitLookup: CommitLookup;
}
