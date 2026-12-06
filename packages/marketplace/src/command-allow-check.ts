/**
 * @dorkos/marketplace — Find skills and commands that may run any command.
 *
 * Walks the skill and command files a package ships and reports each one whose
 * frontmatter `allowed-tools` lets the agent run ANY shell command without
 * asking (`Bash`, `Bash(*)`, a bare `*`; see {@link isBroadCommandAllow}).
 * The package validator turns each finding into a `BROAD_COMMAND_ALLOW`
 * warning (DOR-3059), so an author hears it before publishing.
 *
 * Where it looks mirrors the install preview's reader
 * (`apps/server/.../declarations/package-skills.ts`): `SKILL.md` under the
 * skill folders and at the root, every `.md` under the command folders, and
 * whatever plugin.json `skills` and `commands` name inside the package. It is
 * a warning, so a file it cannot read, a link, or a plugin.json path that
 * leaves the package is skipped here and left to the checks that own it.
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
import { broadCommandAllows, parseAllowedTools } from './command-allows.js';
import { CLAUDE_PLUGIN_MANIFEST_PATH } from './constants.js';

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
}

/**
 * The `BROAD_COMMAND_ALLOW` warning for one file, in words an author acts on.
 *
 * @param finding - The skill or command and its broad entries.
 */
export function describeBroadCommandAllow(finding: BroadCommandAllowFinding): string {
  const what = finding.kind === 'skill' ? 'Skill' : 'Command';
  const allows = finding.allows.map((a) => JSON.stringify(a)).join(', ');
  return (
    `${what} "${finding.name}" lets the agent run any command without asking ` +
    `(allowed-tools: ${allows}). Allow only the commands it needs, for example ` +
    '"Bash(git status:*)".'
  );
}

/**
 * {@link findBroadCommandAllows} as the validator's `BROAD_COMMAND_ALLOW`
 * warnings, one per file.
 *
 * @param packagePath - Absolute path to the package root.
 */
export async function broadCommandAllowIssues(packagePath: string) {
  return (await findBroadCommandAllows(packagePath)).map((finding) => ({
    level: 'warning' as const,
    code: 'BROAD_COMMAND_ALLOW',
    message: describeBroadCommandAllow(finding),
    path: finding.path,
  }));
}

/** How deep a folder is walked; matches the install preview's reader. */
const MAX_DEPTH = 4;

/** Folders whose `SKILL.md` files are skills. */
const SKILL_DIRS = ['skills', '.claude/skills', 'tasks', '.dork/tasks'] as const;

/** Folders whose `.md` files are commands (or skills, when named `SKILL.md`). */
const COMMAND_DIRS = ['commands', '.claude/commands'] as const;

const isSkillFile = (name: string) => name === 'SKILL.md';
const isMarkdown = (name: string) => name.endsWith('.md');

/**
 * Every file under a package-relative folder that `keep` accepts, never
 * following a link and never deeper than {@link MAX_DEPTH}.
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
  await visit(dir, 0);
  return found;
}

/**
 * A plugin.json `skills` or `commands` entry as a package-relative path, or
 * `undefined` when it leaves the package by its spelling or by a link.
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

/** plugin.json's string or string-list field, or none. */
async function pluginJsonPaths(packagePath: string, field: 'skills' | 'commands') {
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
    return [];
  }
  if (parsed === null || typeof parsed !== 'object') return [];
  const value = (parsed as Record<string, unknown>)[field];
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return list.filter((v): v is string => typeof v === 'string');
}

/** Every skill and command file the package ships, package-relative and deduplicated. */
async function skillAndCommandFiles(packagePath: string): Promise<string[]> {
  const files = new Set<string>();
  const add = (paths: string[]) => paths.forEach((p) => files.add(p));
  for (const dir of SKILL_DIRS) add(await filesUnder(packagePath, dir, isSkillFile));
  for (const dir of COMMAND_DIRS) add(await filesUnder(packagePath, dir, isMarkdown));
  if (await isPlainFile(path.join(packagePath, 'SKILL.md'))) files.add('SKILL.md');
  for (const [field, keep] of [
    ['skills', isSkillFile],
    ['commands', isMarkdown],
  ] as const) {
    for (const declared of await pluginJsonPaths(packagePath, field)) {
      const rel = await insidePackage(packagePath, declared);
      if (rel === undefined) continue;
      if (rel.endsWith('.md')) files.add(rel);
      else add(await filesUnder(packagePath, rel, keep));
    }
  }
  return [...files].sort();
}

/** Whether a path is a regular file, not reached through a link at its last step. */
async function isPlainFile(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isFile();
  } catch {
    return false;
  }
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
 * @returns The findings, sorted by path. Never throws.
 */
export async function findBroadCommandAllows(
  packagePath: string
): Promise<BroadCommandAllowFinding[]> {
  const findings: BroadCommandAllowFinding[] = [];
  for (const rel of await skillAndCommandFiles(packagePath)) {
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
    findings.push({
      path: rel,
      kind: path.posix.basename(rel) === 'SKILL.md' ? 'skill' : 'command',
      name: nameOf(rel, data),
      allows,
    });
  }
  return findings;
}
