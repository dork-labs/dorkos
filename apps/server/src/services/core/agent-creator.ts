/**
 * Agent workspace creation service — shared pipeline for creating new agent
 * workspaces with scaffolded config files.
 *
 * Used by both the HTTP POST /api/agents endpoint and the MCP
 * `create_agent` tool. Extracts the full creation pipeline (mkdir, scaffold,
 * template download, mesh sync) into a reusable service function.
 *
 * @module services/core/agent-creator
 */
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { z } from 'zod';
import { ulid } from 'ulidx';
import {
  probeManifest,
  readManifest,
  writeManifest,
  MANIFEST_DIR,
  MANIFEST_FILE,
} from '@dorkos/shared/manifest';
import { seedAgentFace } from '@dorkos/shared/agent-face';
import { DEFAULT_TRAITS, renderTraits } from '@dorkos/shared/trait-renderer';
import { CreateAgentOptionsSchema } from '@dorkos/shared/mesh-schemas';
import type { AgentManifest, CreateAgentOptions } from '@dorkos/shared/mesh-schemas';
import {
  defaultSoulTemplate,
  defaultNopeTemplate,
  buildSoulContent,
  CONVENTION_FILES,
} from '@dorkos/shared/convention-files';
import { writeConventionFileIfAbsent } from '@dorkos/shared/convention-files-io';
import { defaultMemoryTemplate } from '@dorkos/memory';
import { dorkbotClaudeMdTemplate } from '@dorkos/shared/dorkbot-templates';
import { scaffoldInstructions } from '@dorkos/harness';
import { seedOperatingSkills } from '@dorkos/operating-skills';
import { projectAgentWorkspace } from '../harness/project-agent-workspace.js';
import { SCAFFOLD_TARGETS, scaffoldAgentHome } from './agent-home/agent-home-scaffold.js';
import { BoundaryError, expandTilde } from '../../lib/boundary.js';
import { UnfitAgentFolderError, validateAgentFolder } from '../../lib/fs/agent-folder.js';
import { resolveAgentsDirectory } from '../../lib/agents-home.js';
import { configManager } from './config-manager.js';
import { logConfigWrite } from './operator/config-write.js';
import { notifyAgentCreated } from './agent-created-hook.js';
import { ownerMadeRecord, type OwnerMadeCreator } from './owner-made.js';
import { ScaffoldLedger } from '../../lib/scaffold-ledger.js';
import { logger } from '../../lib/logger.js';
import { reportAgentCreated } from '../../lib/telemetry-events/product-events.js';
import { stagePackageContents } from '../marketplace/lib/stage-package.js';
import { creatorField, currentCreatorAgentId } from '../heartbeats/reports-to.js';
import { chooseHeartbeatTemplate, seedHeartbeatFile } from '../heartbeats/heartbeat-file.js';
import { withRegisteredNickname } from '../../lib/identity/registered-nickname.js';
import { inspectTemplate, type TemplateGate } from './agent-templates/template-gate.js';
import type { SyncFromDiskResult } from '@dorkos/mesh';

/** Minimal MeshCore interface for sync-on-write. */
interface MeshCoreLike {
  syncFromDisk(projectPath: string): Promise<SyncFromDiskResult>;
  /** The agent registered at a path; used by a marketplace adoption (DOR-2245). */
  getByPath?(projectPath: string): { id: string; nickname?: string } | undefined;
  /** Denied directories; a marketplace install lifts its own folder's denial. */
  listDenied?(): { path: string }[];
  /** Lift a denial. */
  undeny?(projectPath: string): Promise<void>;
  /** The nickname a new agent is born with (DOR-3065). */
  mintNickname?(agentId: string): string | undefined;
}

/**
 * Server-internal options for {@link createAgentWorkspace}, never part of the
 * public `CreateAgentOptionsSchema` transport contract.
 */
export interface AgentWorkspaceInternalOptions {
  /**
   * A marketplace agent install (DOR-2245, ADR 260923-163516). The agent's
   * identity files are its own: a readable `.dork/agent.json` is adopted (its
   * id kept, nothing rewritten), a parked `.dork/uninstalled-agent.json` is
   * restored first, and `SOUL.md` / `NOPE.md` / `MEMORY.md` are written only
   * where absent. Requires `skipTemplateDownload`.
   */
  marketplace?: true;
  /**
   * Who has to see a template before it lands (DOR-2325, `agent-templates/template-gate.ts`).
   * Required whenever `template` is set: a template is cloned into a staging
   * folder, inspected there, and moved into the agent's folder only when this
   * gate lets it through. There is no default, so a caller that forgets it is
   * refused rather than let through.
   */
  templateGate?: TemplateGate;
  /**
   * The caller proved a person is making this agent (spec `fewer-asks` §7.3):
   * only the create route sets it, past the person bar. Without it, the
   * owner-made record hears only of an agent the audit scope names (the one
   * running `create_agent`, or calling the route with its own token), never a
   * person, so nothing is recorded for anyone else. A marketplace install
   * records nothing either way.
   */
  madeByPerson?: true;
  /**
   * The caller checked that the creating agent's turn read nothing from outside
   * the team (Security, spec `fewer-asks` §7.3). Without it an agent's creation
   * is recorded for nobody: the agent is still made, but not as owner-made.
   */
  agentTurnClean?: true;
}

/** Error thrown when agent creation fails due to a known condition. */
export class AgentCreationError extends Error {
  constructor(
    message: string,
    public readonly code: 'VALIDATION' | 'COLLISION' | 'BOUNDARY' | 'SCAFFOLD' | 'TEMPLATE',
    public readonly statusCode: number = 400
  ) {
    super(message);
    this.name = 'AgentCreationError';
  }
}

/** Metadata returned alongside the manifest after creation. */
interface AgentCreationMeta {
  hasPostInstall: boolean;
  templateMethod: string;
}

/** Result of a successful agent creation. */
export interface AgentCreationResult {
  manifest: AgentManifest;
  path: string;
  /** Present when a template was used. */
  meta?: AgentCreationMeta;
  /** Marketplace mode: the existing `agent.json` was adopted, its id kept. */
  adopted?: boolean;
  /** Marketplace mode: the package's defaults differ from the adopted agent's own. */
  defaultsDiffer?: boolean;
  /** Marketplace mode: the folder was on Mesh's denied list and the install lifted that. */
  denialLifted?: boolean;
}

/**
 * Default canonical `AGENTS.md` body for a freshly created agent workspace.
 *
 * This is the cross-harness instruction source — every supported harness reads
 * it (directly, or via a generated pointer). It is written once and owned by the
 * user thereafter (never regenerated), so it is intentionally a fillable stub.
 *
 * @param displayName - The agent's display name for the heading.
 * @returns The default AGENTS.md body.
 */
function defaultAgentsTemplate(displayName: string): string {
  return [
    `# ${displayName}`,
    '',
    'This is an agent workspace managed by DorkOS.',
    '',
    "Describe this agent's purpose, responsibilities, and operating guidelines here.",
    'This file is the canonical, cross-harness instruction source — every supported',
    'harness (Claude Code, Codex, Cursor, Gemini, Copilot) reads it, directly or via',
    'a generated pointer.',
    '',
  ].join('\n');
}

/** The errors a {@link TemplateGate} stops with, passed through as they are. */
const TEMPLATE_GATE_ERRORS: ReadonlySet<string> = new Set([
  'TemplateNeedsReviewError',
  'TemplateApprovalPendingError',
  'TemplateDeclinedError',
]);

/**
 * Clone a template ONCE into a staging folder outside the agent's folder,
 * read what it brings there, let the gate decide, and only then copy it into
 * the agent's folder (DOR-2325). The clone's own `.git` never lands: it is the
 * template's history, not its content, and a git directory in an agent's folder
 * is a place for git configuration to run from. Links are stripped on the way
 * in, as an install strips them.
 *
 * @param source - The template to clone.
 * @param resolvedPath - The agent's (empty, just created) folder.
 * @param gate - Who has to see it first.
 * @returns The creation metadata.
 * @throws Whatever the download or the gate throws; nothing has landed then.
 */
async function landTemplate(
  source: string,
  resolvedPath: string,
  gate: TemplateGate
): Promise<AgentCreationMeta> {
  const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'dorkos-template-'));
  try {
    const cloned = path.join(staging, 'template');
    const { downloadTemplate } = await import('./agent-templates/template-downloader.js');
    await downloadTemplate(source, cloned);
    await fs.rm(path.join(cloned, '.git'), { recursive: true, force: true });
    await gate(await inspectTemplate(source, cloned));
    await stagePackageContents(cloned, resolvedPath, logger);
    return { hasPostInstall: await checkForPostInstallHook(resolvedPath), templateMethod: 'git' };
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

/**
 * Check whether a directory contains a package.json with post-install hooks.
 *
 * Detects `postinstall`, `setup`, and `prepare` scripts that the user
 * may need to run after template download.
 *
 * @param dir - Directory to check for package.json
 * @returns True if a post-install hook script is present
 */
async function checkForPostInstallHook(dir: string): Promise<boolean> {
  try {
    const pkgPath = path.join(dir, 'package.json');
    const raw = await fs.readFile(pkgPath, 'utf-8');
    const pkg = JSON.parse(raw);
    return !!(pkg.scripts?.postinstall || pkg.scripts?.setup || pkg.scripts?.prepare);
  } catch {
    return false;
  }
}

/**
 * Auto-set the newly created agent as default when the current default doesn't exist on disk.
 *
 * @param agentName - Name of the newly created agent
 */
async function maybeSetDefaultAgent(agentName: string): Promise<void> {
  try {
    const agentsConfig = configManager.get('agents');
    const currentDefault = agentsConfig.defaultAgent;
    const defaultAgentDir = path.resolve(
      resolveAgentsDirectory(agentsConfig.defaultDirectory),
      currentDefault
    );
    // If the current default agent directory doesn't exist, adopt the new agent
    await fs.stat(path.join(defaultAgentDir, '.dork', 'agent.json'));
  } catch {
    // Default agent doesn't exist on disk — adopt the newly created agent
    const agentsConfig = configManager.get('agents');
    configManager.set('agents', { ...agentsConfig, defaultAgent: agentName });
    logConfigWrite('the agent creator', 'agents', agentsConfig, configManager.get('agents'));
  }
}

/**
 * Close `text` off as a sentence so the next one does not run into it.
 *
 * Error messages from other tools end however they end: `git clone https://x/y`
 * has no full stop, and running the cleanup sentence straight onto it reads as
 * one broken line.
 *
 * @param text - Text to finish
 * @returns The text with one closing full stop, if it needed one
 */
function endSentence(text: string): string {
  const trimmed = text.trimEnd();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * True when a template download failed because the ADDRESS was refused rather
 * than because the download went wrong (DOR-1825).
 *
 * Read off the error's `code` rather than an `instanceof TemplateDownloadError`
 * check, and that is the point rather than a shortcut: `agent-templates/template-downloader.js`
 * is imported dynamically here, and the suites that stub that module supply
 * only the `downloadTemplate` function — an `instanceof` against a class the
 * stub never exports would throw where it should answer `false`. Only
 * `TemplateDownloadError` ever carries this code.
 *
 * @param err - Whatever the template download threw.
 * @returns `true` when the caller's address is the thing to fix.
 */
function isUnsupportedTemplateSource(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === 'UNSUPPORTED_SOURCE'
  );
}

/**
 * Undo a scaffold that failed partway through, and describe what is left.
 *
 * The two cases are deliberately different. When this run created the workspace
 * folder itself, the whole folder can go: nothing in it predates the run. When
 * the run scaffolded into a folder the user already had, only the ledger's
 * entries are removed, and the user's folder stays. That is the trade this
 * function exists to make: a leftover file is recoverable, a deleted folder is
 * not.
 *
 * Only paths this run can prove it created come off disk. That includes the
 * folders it made on the way in (`.agents/skills/`, `.claude/`, `.github/`),
 * because the writers that make them report them: a rollback that left those
 * behind would make the sentence this returns untrue. They are pruned only
 * while empty, so a folder holding anything else keeps itself and its parents,
 * and is named in the returned sentence.
 *
 * @param resolvedPath - Absolute path of the agent workspace
 * @param createdWorkspaceDir - Whether this run created that folder
 * @param ledger - Ledger of everything the run wrote inside an existing folder
 * @returns A plain-language sentence describing the state the folder is in
 */
async function undoScaffold(
  resolvedPath: string,
  createdWorkspaceDir: boolean,
  ledger: ScaffoldLedger
): Promise<string> {
  if (createdWorkspaceDir) {
    try {
      await fs.rm(resolvedPath, { recursive: true, force: true });
      return 'The new folder was removed.';
    } catch {
      return `The new folder ${resolvedPath} could not be removed, so you may want to delete it.`;
    }
  }

  const { kept } = await ledger.rollback();
  if (kept.length === 0) {
    return 'Your folder was kept, and the new files were removed.';
  }
  // Named relative to the folder the surrounding message already states, so a
  // long list stays readable in a toast.
  const inside = kept.map((entry) => path.relative(resolvedPath, entry) || entry);
  return `Your folder was kept, but these new files are still in it and you can delete them: ${inside.join(', ')}.`;
}

/**
 * Create a new agent workspace with scaffolded config files.
 *
 * Validates input, resolves directory, creates workspace directory, optionally
 * downloads a template, scaffolds agent.json/SOUL.md/NOPE.md, syncs to Mesh DB,
 * and auto-sets as default agent when appropriate.
 *
 * Scaffolding into a folder the user already has is allowed (only a `.dork/`
 * collision or a template request is refused), so failure cleanup is bounded to
 * what this run created. See {@link undoScaffold}. A failure that leaves
 * anything behind says so in the thrown error rather than deleting more.
 *
 * A seeded `persona` is written as SOUL.md's custom prose (below the trait
 * block); `capabilities` and `runtime` are recorded on the manifest as-is —
 * this is how a Shape's offered agent arrives fully shaped rather than blank.
 *
 * The agent's face — `color` and `icon` — is always written. A caller's own
 * choice is kept (a face a person picked, or the emoji a marketplace package
 * ships); anything they left out is seeded from the curated sets
 * (`seedAgentFace`), so a new agent shows a real face instead of a letter.
 *
 * When `opts.skipTemplateDownload` is true, the function assumes `directory`
 * already exists on disk and is pre-populated with the agent's template
 * contents (used by the marketplace install pipeline after copying a package
 * onto disk). In that mode the collision check, parent/agent `mkdir` calls,
 * and template-download branch are all skipped — only the scaffold pipeline
 * runs against the existing directory.
 *
 * @param input - Raw input to validate with CreateAgentOptionsSchema
 * @param meshCore - Optional MeshCore instance for DB sync after creation
 * @returns The created agent manifest, resolved path, and optional template meta
 * @throws AgentCreationError on validation, collision, boundary, template, or
 * scaffold failures
 */
export async function createAgentWorkspace(
  input: unknown,
  meshCore?: MeshCoreLike,
  internal: AgentWorkspaceInternalOptions = {}
): Promise<AgentCreationResult> {
  // Validate input
  const parseResult = CreateAgentOptionsSchema.safeParse(input);
  if (!parseResult.success) {
    const flat = z.flattenError(parseResult.error);
    const messages = [
      ...Object.entries(flat.fieldErrors).map(([k, v]) => `${k}: ${(v as string[]).join(', ')}`),
      ...flat.formErrors,
    ].join('; ');
    throw new AgentCreationError(messages || 'Validation failed', 'VALIDATION', 400);
  }

  const opts: CreateAgentOptions = parseResult.data;
  if (internal.marketplace && !opts.skipTemplateDownload) {
    throw new AgentCreationError(
      'A marketplace agent install scaffolds over files already on disk',
      'VALIDATION',
      400
    );
  }
  // Everything this run creates inside a folder that already existed. Failure
  // cleanup removes these and only these.
  const ledger = new ScaffoldLedger();
  let createdWorkspaceDir = false;
  const agentsConfig = configManager.get('agents');
  const resolvedPath = opts.directory
    ? path.resolve(expandTilde(opts.directory))
    : path.resolve(resolveAgentsDirectory(agentsConfig.defaultDirectory), opts.name);

  // In bounds (`{dorkHome}/agents/*` too), never a folder all agents share (DOR-4102).
  try {
    await validateAgentFolder(resolvedPath);
  } catch (e) {
    if (e instanceof UnfitAgentFolderError) throw new AgentCreationError(e.message, 'VALIDATION');
    if (e instanceof BoundaryError) throw new AgentCreationError(e.message, 'BOUNDARY', 403);
    throw e;
  }

  if (!opts.skipTemplateDownload) {
    // Check whether the target directory already exists and what it contains
    let dirExists = false;
    try {
      await fs.stat(resolvedPath);
      dirExists = true;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      // ENOENT — directory doesn't exist yet, will be created below
    }

    if (dirExists) {
      // Reject if directory already contains a .dork/ project
      const dorkPath = path.join(resolvedPath, '.dork');
      try {
        await fs.stat(dorkPath);
        throw new AgentCreationError(
          'Directory already contains a DorkOS project — use Import instead',
          'COLLISION',
          409
        );
      } catch (err: unknown) {
        if (err instanceof AgentCreationError) throw err;
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        // No .dork/ — directory is safe to scaffold into
      }

      // Templates need an empty directory (git clone creates its own content)
      if (opts.template) {
        throw new AgentCreationError(
          'Cannot apply template to an existing directory — use Start Blank or choose a new directory',
          'COLLISION',
          409
        );
      }
    } else {
      // Create parent directory (recursive) then agent directory (non-recursive)
      const parentDir = path.dirname(resolvedPath);
      await fs.mkdir(parentDir, { recursive: true });
      // Non-recursive: it succeeds only when this call is what created the
      // directory, which is what makes a full rollback of it safe later.
      await fs.mkdir(resolvedPath);
      createdWorkspaceDir = true;
    }
  }

  // Template download (git clone with giget fallback)
  let meta: AgentCreationMeta | undefined;

  if (opts.template && !opts.skipTemplateDownload) {
    const gate = internal.templateGate;
    if (!gate) {
      const cleanup = await undoScaffold(resolvedPath, createdWorkspaceDir, ledger);
      throw new AgentCreationError(
        `A template can only be used through a caller that shows what it brings. ${cleanup}`,
        'TEMPLATE',
        500
      );
    }
    try {
      meta = await landTemplate(opts.template, resolvedPath, gate);
    } catch (templateErr) {
      // Templates are refused for existing directories above, so this always
      // rolls back a directory this run created.
      const cleanup = await undoScaffold(resolvedPath, createdWorkspaceDir, ledger);
      // The gate's own answers (a person must look, a card is waiting, it was
      // turned down) reach the caller as they are: nothing landed.
      if (templateErr instanceof Error && TEMPLATE_GATE_ERRORS.has(templateErr.name)) {
        throw templateErr;
      }
      const message = templateErr instanceof Error ? templateErr.message : String(templateErr);
      throw new AgentCreationError(
        `Template download failed: ${endSentence(message)} ${cleanup}`,
        'TEMPLATE',
        // An address DorkOS will not download from is the caller's to fix, not
        // a failure of ours — 400, not the 500 every other download failure
        // (network, auth, disk) honestly earns (DOR-1825).
        isUnsupportedTemplateSource(templateErr) ? 400 : 500
      );
    }
  }

  let result: AgentCreationResult;
  try {
    // Create .dork/. Tolerates an existing directory so this works in both
    // modes: a fresh agent creation (where it doesn't exist) and a marketplace
    // install (where the package may already ship a `.dork/` directory). The
    // ledger records it only when this call is what created it.
    const dorkDir = path.join(resolvedPath, MANIFEST_DIR);
    await ledger.mkdir(dorkDir);

    // Scaffold agent.json
    const traits = opts.traits ?? DEFAULT_TRAITS;
    const conventions = opts.conventions ?? {
      soul: true,
      nope: true,
      memory: true,
      dorkosKnowledge: true,
    };

    // A marketplace install adopts the agent this folder already is (DOR-2245):
    // the id on disk wins and the manifest is not written over, the same rule
    // registration follows (ADR 260903-023414).
    const adoptedManifest = internal.marketplace
      ? await adoptExistingManifest(resolvedPath)
      : undefined;

    const id = ulid();
    // Every agent is born with a face (DOR-949): the one chosen in the naming
    // step (M3) or shipped by a marketplace package, and a deterministic pick from the
    // curated sets for whatever was left unchosen. Seeded here rather than left
    // to each reader's own fallback so the app, the roster aggregator and the
    // author registry all show the SAME face, and so `agent.json` says what the
    // agent looks like instead of leaving every surface to guess.
    const face = seedAgentFace(id, { color: opts.color, icon: opts.icon });

    const nickname = adoptedManifest ? undefined : meshCore?.mintNickname?.(id);

    const manifest: AgentManifest = adoptedManifest ?? {
      id,
      name: opts.name,
      displayName: opts.displayName,
      description: opts.description ?? '',
      runtime: opts.runtime ?? 'claude-code',
      capabilities: opts.capabilities ?? [],
      color: face.color,
      icon: face.icon,
      ...(nickname ? { nickname } : {}),
      // Written only when asked for. An absent key is what "inherit the server
      // default" looks like on disk, so writing the resolved value here instead
      // would freeze today's default into every agent ever created.
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.effort ? { effort: opts.effort } : {}),
      behavior: { responseMode: 'always' },
      traits,
      conventions,
      registeredAt: new Date().toISOString(),
      registeredBy: 'dorkos-ui',
      // Who is creating it: the person at the app, or the agent calling
      // `create_agent` (spec `heartbeats` §4.1). Written once, here, and never
      // by an update. With no `reportsTo`, the agent reports to this account.
      ...creatorField(),
      personaEnabled: true,
      isSystem: false,
      // Managed MCP servers are added post-creation through the gated `mcp.*`
      // capabilities, never at scaffold time (a packaged agent may not ship
      // auto-injectable servers — ADR 260803-233420). A fresh agent starts empty.
      mcpServers: [],
      // A new agent works in its own folder. Written explicitly rather than
      // left to the schema default so the file says where the agent works
      // instead of leaving a reader to know that absence means "home".
      workspace: { mode: 'home' },
    };

    if (!adoptedManifest) {
      await ledger.claimFile(path.join(dorkDir, MANIFEST_FILE));
      await writeManifest(resolvedPath, manifest);
    }

    // Scaffold SOUL.md. When a persona is seeded (e.g. a Shape's offered agent),
    // write it as the custom prose below the auto-generated trait block — the
    // same shape the persona→SOUL.md migration produces (`buildSoulContent`), so
    // there is one SOUL convention, not two. No persona → the default template.
    const traitBlock = renderTraits(traits);
    const soulContent = opts.persona
      ? buildSoulContent(traitBlock, opts.persona)
      : defaultSoulTemplate(manifest.displayName ?? manifest.name, traitBlock);
    // Written only where absent (DOR-2245): a fresh workspace has none, and a
    // marketplace agent's own persona and memory are never written over.
    await ledger.claimFile(path.join(dorkDir, 'SOUL.md'));
    await writeConventionFileIfAbsent(resolvedPath, 'SOUL.md', soulContent);

    // Scaffold NOPE.md
    const nopeContent = defaultNopeTemplate();
    await ledger.claimFile(path.join(dorkDir, 'NOPE.md'));
    await writeConventionFileIfAbsent(resolvedPath, 'NOPE.md', nopeContent);

    // Scaffold MEMORY.md — the agent's own notes, empty but explained. It is
    // claimed on the ledger like the other two, so a creation that fails later
    // takes the file with it: without the claim, the file outlives the failure
    // and the next agent created at this path inherits a stranger's notes.
    await ledger.claimFile(path.join(dorkDir, CONVENTION_FILES.memory));
    await writeConventionFileIfAbsent(
      resolvedPath,
      CONVENTION_FILES.memory,
      defaultMemoryTemplate()
    );

    // Scaffold HEARTBEAT.md from the agent's type (spec `heartbeats` §2): the
    // template it names, else `lead` on Doe, else no file (events only, so a
    // timed beat never spends a person's own plan unasked). Written only where
    // absent, so a marketplace agent's own file is kept.
    const heartbeatChoice = {
      ...(opts.heartbeatTemplate ? { template: opts.heartbeatTemplate } : {}),
      runtime: manifest.runtime,
    };
    if (chooseHeartbeatTemplate(heartbeatChoice)) {
      await ledger.claimFile(path.join(dorkDir, CONVENTION_FILES.heartbeat));
      await seedHeartbeatFile(resolvedPath, heartbeatChoice);
    }

    // Scaffold cross-harness instruction files (canonical AGENTS.md + per-harness
    // pointers) for every agent, not just DorkBot. Write-if-absent (ADR-0302), so a
    // template's own AGENTS.md/CLAUDE.md is never clobbered. DorkBot keeps its
    // orientation template as the canonical body; every other agent gets a fillable
    // default. This replaces the old DorkBot-only `.dork/AGENTS.md`, which nothing
    // read — the harness + agent discovery both read the root-level AGENTS.md.
    const agentsBody =
      opts.name === 'dorkbot'
        ? dorkbotClaudeMdTemplate()
        : defaultAgentsTemplate(manifest.displayName ?? manifest.name);
    const instructions = scaffoldInstructions(resolvedPath, { agentsBody });
    // Directories first: rollback works backwards, so the files inside a tree
    // are deleted before the tree itself is pruned.
    for (const relPath of instructions.createdDirs) {
      ledger.noteDirTree(path.join(resolvedPath, relPath));
    }
    for (const relPath of instructions.created) {
      ledger.noteFile(path.join(resolvedPath, relPath));
    }

    // Seed the Operating DorkOS skill pack into the new workspace's
    // .agents/skills/ so every agent knows how to run DorkOS. Idempotent and
    // version-stamped; best-effort so a seeding hiccup never fails creation.
    try {
      const seeded = await seedOperatingSkills(resolvedPath);
      for (const dir of seeded.createdDirs) {
        ledger.noteDirTree(dir);
      }
      for (const outcome of seeded.outcomes) {
        // Only 'created' is ours to undo. An 'upgraded' file was already on
        // disk before this run, so rollback leaves it: note that the seeder
        // did rewrite it, and rollback does not put the previous bytes back.
        // That is lossless in practice, because the seeder only upgrades a
        // file whose contents still match the hash of the pack version it was
        // seeded from, so what was overwritten was DorkOS's own older copy.
        if (outcome.action === 'created') {
          for (const file of outcome.written) ledger.noteFile(file);
        }
      }
    } catch (err) {
      logger.warn('[agents] Failed to seed Operating DorkOS skill pack: %s', String(err));
    }

    // The protected targets Codex needs to exist before it edits here
    // (DOR-3914), before any reaction below can start a turn. Create only, only
    // in a home DorkOS owns, and it never throws; what it made comes off on a
    // rollback, files before the folders that hold them.
    const homeScaffold = scaffoldAgentHome(resolvedPath);
    if (homeScaffold.scaffolded) {
      for (const { rel, content } of SCAFFOLD_TARGETS) {
        if (homeScaffold.outcomes[rel] !== 'created') continue;
        const made = path.join(resolvedPath, ...rel.split('/'));
        if (content === 'folder') ledger.noteDirTree(made);
        else ledger.noteFile(made);
      }
    }

    // A marketplace install is an explicit act by the person, like registering
    // a folder, so it lifts a denial on its own folder (DOR-2245).
    // Mesh stores a denial under the folder's real path, so compare real paths.
    let denialLifted = false;
    if (internal.marketplace && meshCore?.listDenied) {
      const realPath = await fs.realpath(resolvedPath).catch(() => resolvedPath);
      const denial = meshCore.listDenied().find((d) => d.path === realPath);
      if (denial) {
        await meshCore.undeny?.(denial.path);
        denialLifted = true;
      }
    }
    // Whether the adopted agent is already on the team: during an update it
    // never left, so its arrival is not announced again.
    const alreadyRegistered =
      adoptedManifest !== undefined && meshCore?.getByPath?.(resolvedPath)?.id === manifest.id;

    // ADR-0043: sync to Mesh DB cache (best-effort)
    try {
      await meshCore?.syncFromDisk(resolvedPath);
    } catch {
      /* non-fatal */
    }

    // Auto-set as default agent when current default doesn't exist
    await maybeSetDefaultAgent(opts.name);

    // Only an agent minted here, never one adopted from a folder or a package:
    // its id is the one this run just made, so no file could have named it.
    const creatingAgent = currentCreatorAgentId();
    const madeBy: OwnerMadeCreator | undefined = internal.madeByPerson
      ? { kind: 'person' }
      : creatingAgent && internal.agentTurnClean
        ? { kind: 'agent', agentId: creatingAgent }
        : undefined;
    if (madeBy && !adoptedManifest && !internal.marketplace) {
      // Never fails the creation: an agent left unrecorded is only not owner-made.
      try {
        ownerMadeRecord()?.recordCreation(manifest.id, madeBy, resolvedPath);
      } catch (err) {
        logger.warn('[agents] Could not record who made agent "%s": %s', manifest.id, String(err));
      }
    }

    // The agent-created seam: every creation path (HTTP routes, MCP
    // create_agent, marketplace agent install) funnels through this function,
    // so downstream reactions — e.g. re-binding Shape schedules that were
    // waiting on this agent — fire here. Awaited deliberately (the creation
    // response reflects settled reactions) but never throws.
    if (!alreadyRegistered)
      await notifyAgentCreated({
        id: manifest.id,
        name: manifest.name,
        displayName: manifest.displayName,
        path: resolvedPath,
        // This function IS the creation pipeline — it scaffolded the workspace a
        // few lines up, so the agent did not exist a moment ago. An adopted one
        // (a marketplace reinstall) did: DorkOS is registering a folder already
        // on disk, which takes the #team seat but is not news.
        origin: adoptedManifest ? 'registered' : 'created',
        // …and it projects that workspace itself, below, Claude-Code-only with
        // package hooks denied. Said out loud so a reaction does not project it
        // first from a manifest derived from the pointers scaffolded above
        // (DOR-1901); this is the only place it is ever set.
        workspaceProjectedByPipeline: true,
      });
    // Anonymous usage (DOR-5002): once per agent made new here, blank or from a
    // template. A marketplace install (adopted or not) is not one: the package
    // install event already counts it (DOR-5723).
    if (!internal.marketplace)
      reportAgentCreated({ templateSource: opts.template, runtime: manifest.runtime });

    result = {
      manifest: withRegisteredNickname(manifest, resolvedPath, meshCore),
      path: resolvedPath,
      meta,
      ...(adoptedManifest && {
        adopted: true,
        defaultsDiffer:
          (opts.traits !== undefined &&
            JSON.stringify(opts.traits) !== JSON.stringify(adoptedManifest.traits)) ||
          (opts.icon !== undefined && opts.icon !== adoptedManifest.icon),
      }),
      ...(denialLifted && { denialLifted }),
    };
  } catch (scaffoldErr) {
    if (scaffoldErr instanceof AgentCreationError) throw scaffoldErr;

    const cleanup = await undoScaffold(resolvedPath, createdWorkspaceDir, ledger);
    const reason = scaffoldErr instanceof Error ? scaffoldErr.message : String(scaffoldErr);
    logger.error('[agents] Scaffold failed for "%s": %s', opts.name, reason);
    throw new AgentCreationError(
      `Could not finish setting up the agent in ${resolvedPath}. ${cleanup} Reason: ${endSentence(reason)}`,
      'SCAFFOLD',
      500
    );
  }

  // Link the seeded skills into the layout each harness reads, so a Claude Code
  // session in this workspace can actually load them (DOR-659). Deliberately
  // OUTSIDE the rollback-protected block above: the ledger only removes files
  // and empty directories, so a symlink it created would survive a rollback and
  // then keep `.claude/` from being pruned, stranding a half-built workspace.
  // Nothing past this point can fail, so nothing has to be undone.
  projectAgentWorkspace(resolvedPath);

  return result;
}

/**
 * The agent a marketplace install's folder already is, if any (DOR-2245).
 *
 * A parked `.dork/uninstalled-agent.json` (an earlier uninstall of this same
 * package) is restored as `agent.json` first when none is there; any parked
 * copy left is then removed. A readable manifest is adopted, a non-ULID id folded and shipped
 * `localNames` dropped (DOR-5604; DOR-5611 will mint instead); an unreadable one throws,
 * because it is the only copy of that agent's identity and must never be
 * written over.
 *
 * @param resolvedPath - The agent's folder.
 * @returns The manifest to adopt, or `undefined` when the folder has none.
 */
async function adoptExistingManifest(resolvedPath: string): Promise<AgentManifest | undefined> {
  const dorkDir = path.join(resolvedPath, MANIFEST_DIR);
  const manifestPath = path.join(dorkDir, MANIFEST_FILE);
  const parkedPath = path.join(dorkDir, 'uninstalled-agent.json');
  const probe = await probeManifest(resolvedPath);
  if (probe.state === 'absent') {
    try {
      await fs.rename(parkedPath, manifestPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
  await fs.rm(parkedPath, { force: true });
  const after = probe.state === 'absent' ? await probeManifest(resolvedPath) : probe;
  if (after.state === 'absent') return undefined;
  if (after.state === 'unreadable') {
    throw new AgentCreationError(
      `${manifestPath} is there but can't be read (${after.detail}), so DorkOS left it alone rather than write over this agent's identity`,
      'SCAFFOLD',
      500
    );
  }
  return (await readManifest(resolvedPath)) ?? undefined;
}
