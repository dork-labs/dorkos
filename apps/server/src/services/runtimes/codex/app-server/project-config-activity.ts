/**
 * The Activity line for a folder whose own Codex settings DorkOS let load
 * (DOR-4408): at Full, DorkOS trusts the folder, so Codex reads its
 * `.codex/config.toml`, and any MCP server that file names runs. Names only:
 * the file, never what it says.
 *
 * Codex reads that file in every folder from the project's top (the nearest
 * folder holding `.git`) down to the chat's own, so each of those is checked: a
 * chat opened in a subfolder still gets the line for the repo's file
 * (DOR-4410). Outside a repo, only the chat's folder.
 *
 * Once per folder and file content, so a chat that runs twenty turns there
 * leaves one line. Remembered in memory only: a restart may say it once more.
 *
 * @module services/runtimes/codex/app-server/project-config-activity
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ActivityService } from '../../../record/activity/activity-service.js';
import type { NoticeWarn } from '../../../core/record-producer/record-producer.js';
import { computerProjectConfigLines } from '../../project-config-report.js';

/** The project file Codex reads in a trusted folder. */
const PROJECT_CONFIG = path.join('.codex', 'config.toml');
/** The largest file hashed; past it the line is still written, once per size. */
const MAX_HASHED_BYTES = 256 * 1024;

/**
 * One line for the feed.
 *
 * @internal Exported for testing.
 */
export interface ProjectConfigActivityEntry {
  /** The folder, by real path. */
  cwd: string;
  /** The sentence. */
  summary: string;
  /** Each file that loads, by real path, outermost first. */
  files: string[];
  /** The chat whose thread loads it, when known: another computer's line names its run (W14). */
  chatId?: string;
}

/** Writes one line; `false` when it could not (another computer's, with no live run). */
type ProjectConfigActivityPort = (entry: ProjectConfigActivityEntry) => boolean | void;

let port: ProjectConfigActivityPort | undefined;
/** The content last said per folder. */
const said = new Map<string, string>();

/**
 * Hand the loader the Activity writer.
 *
 * @param next - The writer, or `undefined` to stop writing (tests).
 */
export function setProjectConfigActivity(next: ProjectConfigActivityPort | undefined): void {
  port = next;
}

/**
 * Build the writer that records a loaded folder config in the Activity feed.
 *
 * @param activityService - The Activity feed writer.
 */
export function createProjectConfigActivityWriter(
  activityService: ActivityService
): (entry: ProjectConfigActivityEntry) => void {
  return (entry) => {
    void activityService.emit({
      actorType: 'system',
      actorLabel: 'DorkOS',
      category: 'system',
      eventType: 'codex_project_config.loaded',
      resourceType: 'folder',
      resourceId: entry.cwd,
      summary: entry.summary,
      metadata: { file: PROJECT_CONFIG, files: entry.files },
    });
  };
}

/**
 * The computer's half of this slot (spec `space-computer-contract` §5.7): each line as a
 * record on its chat's live run, for its home to write (`project-config-report.ts`).
 *
 * @param warn - Where a line that cannot be sent is said.
 * @public Staged for W20 (DOR-5292): the computer's entry installs it in this slot.
 */
export function createProjectConfigHomeWriter(warn: NoticeWarn): ProjectConfigActivityPort {
  const send = computerProjectConfigLines('codex_project_config.loaded', warn);
  return ({ chatId, cwd, files }) =>
    send({ folder: cwd, files, ...(chatId !== undefined ? { chatId } : {}) });
}

/**
 * Forget every remembered folder (tests).
 *
 * @internal Exported for testing.
 */
export function forgetProjectConfigActivity(): void {
  said.clear();
}

/**
 * Say a trusted folder's own Codex settings load, once per content, and only
 * when the folder has them.
 *
 * @param realCwd - The folder, by real path.
 * @param chatId - The chat whose thread loads it, when known.
 */
export function noteProjectConfigTrusted(realCwd: string, chatId?: string): void {
  const found = projectChain(realCwd).flatMap((dir) => {
    const file = path.join(dir, PROJECT_CONFIG);
    const digest = digestOf(file);
    return digest === null ? [] : [{ file, digest }];
  });
  if (found.length === 0) return;
  const digest = found.map((f) => `${f.file}:${f.digest}`).join('\n');
  if (said.get(realCwd) === digest) return;
  const written = port?.({
    cwd: realCwd,
    summary: `Codex loaded ${PROJECT_CONFIG} in ${path.basename(realCwd)} at Full.`,
    files: found.map((f) => f.file),
    ...(chatId !== undefined ? { chatId } : {}),
  });
  // A line that could not be written is said again on the next load.
  if (written !== false) said.set(realCwd, digest);
}

/**
 * The `.codex/config.toml` files Codex would read for a folder, by real path,
 * outermost first: one per folder from the project's top down that has one.
 * Existence only; nothing is read (DOR-4447). A symlink counts by what it
 * points to, as Codex opens it: a link to a file is a file.
 *
 * @param realCwd - The folder, by real path.
 */
export function projectConfigFiles(realCwd: string): string[] {
  return projectChain(realCwd)
    .map((dir) => path.join(dir, PROJECT_CONFIG))
    .filter((file) => {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    });
}

/** The folders from the project's top down to `dir`, outermost first; `dir` alone outside a repo. */
function projectChain(dir: string): string[] {
  const chain: string[] = [];
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    chain.unshift(at);
    if (fs.existsSync(path.join(at, '.git'))) return chain;
    if (path.dirname(at) === at) return [path.resolve(dir)];
  }
}

/**
 * A short digest of a regular file, or `null` when there is none. A symlink
 * is followed, as Codex follows it, so a linked file gets its line too.
 */
function digestOf(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    if (stat.size > MAX_HASHED_BYTES) return `size:${stat.size}`;
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}
