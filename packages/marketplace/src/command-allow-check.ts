/**
 * @dorkos/marketplace — Find skills and commands that may run any command.
 *
 * Walks the skill and command files a package ships and reports each one whose
 * frontmatter `allowed-tools` lets the agent run ANY shell command without
 * asking (`Bash`, `Bash(*)`, `Bash(sh:*)`, a bare `*`; see
 * {@link isBroadCommandAllow}). The package validator turns each finding into a
 * `BROAD_COMMAND_ALLOW` warning (DOR-3059), so an author hears it before
 * publishing.
 *
 * Where it looks is exactly where the install preview's reader looks
 * (`skillFilesOf` in `apps/server/.../declarations/package-skills.ts`), so every
 * warning here is a row the person sees on the install card:
 * `skills/<name>/SKILL.md`, a root `SKILL.md`, whatever plugin.json `skills`
 * adds, the `.md` files under `commands/` (which plugin.json `commands`
 * replaces), and, for an agent package, the folders its own sessions load from.
 * It is a warning, so a file it cannot read, a link, or a folder that leaves
 * the package is skipped here and left to the checks that own it.
 *
 * Node.js-only (it reads the file system).
 *
 * @module @dorkos/marketplace/command-allow-check
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseFrontmatter } from '@dorkos/skills/frontmatter';
import { PACKAGE_TEXT_MAX_BYTES, readPackageFileWithin } from '@dorkos/shared/bounded-read';
import { isWithinDirectory } from '@dorkos/shared/paths';
import {
  ALLOW_REASON_MAX_CHARS,
  broadCommandAllows,
  parseAllowedTools,
  readAllowReason,
  type AllowReason,
} from './command-allows.js';
import { CLAUDE_PLUGIN_MANIFEST_PATH, EFFECT_BEARING_PATHS } from './constants.js';

/** One skill or command file that lets the agent run any command. */
export interface BroadCommandAllowFinding {
  /** The file, relative to the package root, with `/` separators. */
  path: string;
  /** Whether it is a skill (`SKILL.md`) or a command (any other `.md`). */
  kind: 'skill' | 'command';
  /** Its frontmatter `name`, else its folder (or file) name. */
  name: string;
  /** The broad entries, as written. */
  allows: string[];
  /** Its own `metadata.allowed-tools-reason`, when it gives one. */
  reason?: AllowReason;
}

/**
 * The `BROAD_COMMAND_ALLOW` warning for one file, in words an author acts on.
 *
 * @param finding - The skill or command and its broad entries.
 */
function describeBroadCommandAllow(finding: BroadCommandAllowFinding): string {
  const what = finding.kind === 'skill' ? 'Skill' : 'Command';
  const allows = finding.allows.map((a) => JSON.stringify(a)).join(', ');
  const head = `${what} "${finding.name}" lets the agent run any shell command without asking (allowed-tools: ${allows}).`;
  if (finding.reason === undefined) {
    return (
      `${head} Allow only the commands it needs, for example "Bash(git status:*)", ` +
      'or explain why in metadata.allowed-tools-reason. People see that before they install.'
    );
  }
  const cut = finding.reason.cut
    ? ` It's over ${ALLOW_REASON_MAX_CHARS} characters, so people see it cut short.`
    : '';
  return `${head} People see metadata.allowed-tools-reason before they install.${cut}`;
}

/**
 * {@link findBroadCommandAllows} as the validator's `BROAD_COMMAND_ALLOW`
 * warnings, one per file.
 *
 * Only for a package as its author ships it: an installed tree (the
 * installed-package listing) gets none, since nothing there reads them.
 *
 * @param packagePath - Absolute path to the package root.
 * @param type - The package's type. An agent's own session folders are read too.
 * @param tree - What kind of tree is being validated; defaults to `'package'`.
 */
export async function broadCommandAllowIssues(
  packagePath: string,
  type: string,
  tree: 'package' | 'installed' = 'package'
) {
  if (tree !== 'package') return [];
  return (await findBroadCommandAllows(packagePath, type === 'agent')).map((finding) => ({
    level: 'warning' as const,
    code: 'BROAD_COMMAND_ALLOW',
    message: describeBroadCommandAllow(finding),
    path: finding.path,
  }));
}

/** How deep a folder is walked; matches the install preview's reader. */
const MAX_DEPTH = 4;

/**
 * Where an agent's own sessions load skills and commands from its working
 * directory, read only for an agent package (the preview's
 * `AGENT_WORKSPACE_SKILL_DIRS`).
 */
const AGENT_WORKSPACE_DIRS = [
  { dir: '.claude/skills', kind: 'skill' },
  { dir: '.claude/commands', kind: 'command' },
  { dir: '.agents/skills', kind: 'skill' },
] as const;

const isSkillFile = (name: string) => name === 'SKILL.md';
const isMarkdown = (name: string) => name.endsWith('.md');

/**
 * A package-relative folder or file as a normalized package-relative path, or
 * `undefined` when it is absent or leaves the package by its spelling or by a
 * link (a plugin.json `skills: "../.."`, a linked `.claude`).
 */
async function insidePackage(packagePath: string, declared: string): Promise<string | undefined> {
  const root = path.resolve(packagePath);
  const target = path.resolve(root, declared);
  if (!isWithinDirectory(target, root)) return undefined;
  try {
    const [real, realRoot] = await Promise.all([fs.realpath(target), fs.realpath(root)]);
    if (!isWithinDirectory(real, realRoot)) return undefined;
  } catch {
    return undefined; // Absent: nothing to walk.
  }
  return path.relative(root, target).split(path.sep).join('/') || '.';
}

/**
 * Every file under a package-relative folder that `keep` accepts, never
 * following a link, never deeper than {@link MAX_DEPTH}, and never in a folder
 * that leaves the package.
 */
async function filesUnder(
  packagePath: string,
  dir: string,
  keep: (name: string) => boolean
): Promise<string[]> {
  const found: string[] = [];
  async function visit(rel: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) return;
    let entries;
    try {
      if (!(await fs.lstat(path.join(packagePath, rel))).isDirectory()) return;
      entries = await fs.readdir(path.join(packagePath, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = path.posix.join(rel, entry.name);
      if (entry.isDirectory()) await visit(child, depth + 1);
      else if (entry.isFile() && keep(entry.name)) found.push(child);
    }
  }
  const start = await insidePackage(packagePath, dir);
  if (start !== undefined) await visit(start, 0);
  return found;
}

/** Whether a path is a regular file, not a link. */
async function isPlainFile(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * plugin.json's string or string-list field: `undefined` when it does not set
 * the field (or has no readable plugin.json), else its strings.
 */
async function pluginJsonPaths(
  packagePath: string,
  field: 'skills' | 'commands'
): Promise<string[] | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      await readPackageFileWithin(
        packagePath,
        CLAUDE_PLUGIN_MANIFEST_PATH,
        PACKAGE_TEXT_MAX_BYTES,
        'The file'
      )
    );
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== 'object') return undefined;
  const value = (parsed as Record<string, unknown>)[field];
  if (value === undefined) return undefined;
  const list = Array.isArray(value) ? value : [value];
  return list.filter((v): v is string => typeof v === 'string');
}

/**
 * Every skill and command file the install preview reads, package-relative,
 * deduplicated and sorted.
 */
async function skillAndCommandFiles(
  packagePath: string,
  agentWorkspace: boolean
): Promise<string[]> {
  const files = new Set<string>();
  const add = (paths: string[]) => paths.forEach((p) => files.add(p));
  const fromDeclared = async (declared: string, keep: (name: string) => boolean) => {
    const rel = await insidePackage(packagePath, declared);
    if (rel === undefined) return;
    if (!rel.endsWith('.md')) add(await filesUnder(packagePath, rel, keep));
    else if (await isPlainFile(path.join(packagePath, rel))) files.add(rel);
  };

  add(await filesUnder(packagePath, EFFECT_BEARING_PATHS.skills, isSkillFile));
  if (await isPlainFile(path.join(packagePath, EFFECT_BEARING_PATHS.rootSkill))) {
    files.add(EFFECT_BEARING_PATHS.rootSkill);
  }
  for (const declared of (await pluginJsonPaths(packagePath, 'skills')) ?? []) {
    await fromDeclared(declared, isSkillFile);
  }
  // plugin.json `commands` replaces the default folder, for Claude Code and the preview.
  const commands = (await pluginJsonPaths(packagePath, 'commands')) ?? [
    EFFECT_BEARING_PATHS.commands,
  ];
  for (const declared of commands) await fromDeclared(declared, isMarkdown);
  if (agentWorkspace) {
    for (const { dir, kind } of AGENT_WORKSPACE_DIRS) {
      add(await filesUnder(packagePath, dir, kind === 'skill' ? isSkillFile : isMarkdown));
    }
  }
  return [...files].sort();
}

/** A skill's name: its frontmatter `name`, else its folder (or file) name. */
function nameOf(rel: string, data: Record<string, unknown>): string {
  if (typeof data.name === 'string' && data.name.length > 0) return data.name;
  const base = path.posix.basename(rel);
  if (base !== 'SKILL.md') return path.posix.basename(rel, '.md');
  const parent = path.posix.basename(path.posix.dirname(rel));
  return parent === '.' ? 'SKILL.md' : parent;
}

/**
 * Every skill and command file in the package whose `allowed-tools` lets the
 * agent run any command without asking.
 *
 * @param packagePath - Absolute path to the package root.
 * @param agentWorkspace - The package is an agent: also read the folders its
 *   own sessions load skills and commands from.
 * @returns The findings, sorted by path. Never throws.
 * @internal Exported for testing.
 */
export async function findBroadCommandAllows(
  packagePath: string,
  agentWorkspace = false
): Promise<BroadCommandAllowFinding[]> {
  const findings: BroadCommandAllowFinding[] = [];
  for (const rel of await skillAndCommandFiles(packagePath, agentWorkspace)) {
    let data: Record<string, unknown>;
    try {
      const text = await readPackageFileWithin(
        packagePath,
        rel,
        PACKAGE_TEXT_MAX_BYTES,
        'The file'
      );
      data = parseFrontmatter(text).data;
    } catch {
      continue;
    }
    const allows = broadCommandAllows(parseAllowedTools(data['allowed-tools']));
    if (allows.length === 0) continue;
    const reason = readAllowReason(data);
    findings.push({
      path: rel,
      kind: path.posix.basename(rel) === 'SKILL.md' ? 'skill' : 'command',
      name: nameOf(rel, data),
      allows,
      ...(reason ? { reason } : {}),
    });
  }
  return findings;
}
