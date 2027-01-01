/**
 * Whether a local tool server Claude Code holds belongs to a turn's folders, wherever it is
 * registered: in the account's settings, in DorkOS, or in a file above the folder.
 *
 * @module services/runtimes/claude-code/tool-gate/key-level/live-servers
 */
import fs from 'node:fs';
import path from 'node:path';
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk';
import { inside, locate, type ReadFolders } from '../held-turn-reads.js';

/** One server, as the live process lists it. */
export type ListedServer = Pick<McpServerStatus, 'scope' | 'source' | 'config'>;

/** Where a server registered for one folder comes from. Any other is for every folder. */
const FOR_THE_FOLDER: ReadonlySet<string> = new Set(['local', 'project']);

/** What separates the paths in a shell line, an option's value or a list. */
const BETWEEN_PATHS = /[\s'"`=:,;&|()<>]+/;

/** A variable that opens a path, such as `$PWD/`. */
const LEADING_VARIABLE = /^\$\{?\w+\}?\//;

/** The words a server is started with. None when nothing starts on this computer. */
function startWords(config: NonNullable<ListedServer['config']>): string[] {
  const { command, args, headersHelper } = config as {
    command?: string;
    args?: string[];
    headersHelper?: string;
  };
  return [command, ...(args ?? []), headersHelper].filter((word) => Boolean(word)) as string[];
}

/** Whether a word holds a folder's own path, which may have spaces in it. */
function holdsPath(word: string, folder: string): boolean {
  return word
    .split(folder)
    .slice(1)
    .some((rest) => !/^[\w.-]/.test(rest));
}

/** Whether a word names one of the folders, or something in one. */
function namesInside(word: string, cwd: string, folders: readonly string[]): boolean {
  if (folders.some((folder) => holdsPath(word, folder))) return true;
  return [word, ...word.split(BETWEEN_PATHS)].some((part) => {
    const named = part.replace(LEADING_VARIABLE, '');
    if (named === '') return false;
    const target = path.resolve(cwd, named);
    // Any word reads as a relative path, so one counts only when something is there.
    if (!path.isAbsolute(named) && !fs.lstatSync(target, { throwIfNoEntry: false })) return false;
    return !locate(target).known || inside(target, folders);
  });
}

/**
 * Whether any of these servers starts on this computer for the turn's folders: one registered for
 * the folder, or one started with the path of something in them. A server listed without its settings
 * counts too, unless it runs inside DorkOS.
 *
 * @param servers - The servers the live process holds.
 * @param folders - The folders the launch opened, and the agent's home.
 */
export function serversStartHere(servers: readonly ListedServer[], folders: ReadFolders): boolean {
  const { cwd, roots, agentHome } = folders;
  const all = [cwd, ...roots, ...(agentHome ? [agentHome] : [])].map((folder) =>
    path.resolve(folder)
  );
  return servers.some(({ scope, source = scope, config }) => {
    if (config === undefined) return source !== 'sdk';
    const words = startWords(config);
    if (words.length === 0) return false;
    if (source !== undefined && FOR_THE_FOLDER.has(source)) return true;
    return words.some((word) => namesInside(word, cwd, all));
  });
}
