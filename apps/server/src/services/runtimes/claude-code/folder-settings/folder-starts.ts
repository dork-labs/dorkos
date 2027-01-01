/**
 * Whether a folder's own files can start a command or a local tool server by themselves, read from
 * disk as Claude Code would read them: a hook or another command in its settings, a hook or a
 * server in a skill, a command or a subagent, `.mcp.json`, and the agent file's servers. A server
 * reached only by URL starts nothing here. What can't be read counts as able to start something.
 *
 * It reads the same values the folder settings approval does (`folder-config-pin.ts`), and answers
 * another question: whether anything there starts by itself.
 *
 * @module services/runtimes/claude-code/folder-settings/folder-starts
 */
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { readFolderConfigParts } from './folder-config-pin.js';

/** The settings that run a command, each by itself. */
const COMMAND_SETTINGS = [
  'hooks',
  'statusLine',
  'subagentStatusLine',
  'fileSuggestion',
  'apiKeyHelper',
  'awsAuthRefresh',
  'awsCredentialExport',
  'gcpAuthRefresh',
  'otelHeadersHelper',
  'proxyAuthHelper',
] as const;

/** What a value that could not be read as settings holds instead. */
const UNREAD = ['malformed', 'unverifiable', 'notAnObject', 'unparseable'] as const;

/** Whether a value is an object with keys, not a list. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Whether anything at all is set in a value. */
function isSet(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return false;
  if (typeof value !== 'object') return true;
  return Object.values(value).some(isSet);
}

/** Whether a value could not be read. */
function isUnread(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  return !isRecord(value) || UNREAD.some((key) => Object.hasOwn(value, key));
}

/**
 * Whether servers, listed or by name, include one that runs a command here. A server reached by URL
 * can still name a command that writes its headers.
 */
function namesCommand(servers: unknown): boolean {
  if (servers === null || typeof servers !== 'object') return false;
  if (isRecord(servers) && (isSet(servers.command) || isSet(servers.headersHelper))) return true;
  return Object.values(servers).some(namesCommand);
}

/** Whether one folder's own files start something. */
function startsIn(folder: string): boolean {
  const { values, unverifiable } = readFolderConfigParts(folder);
  if (unverifiable.length > 0) return true;
  const { agentFiles, files: _scripts, ...settings } = values.hooks as Record<string, unknown>;
  for (const file of Object.values(settings)) {
    if (isUnread(file)) return true;
    if (isRecord(file) && COMMAND_SETTINGS.some((key) => isSet(file[key]))) return true;
  }
  for (const [, fields] of (agentFiles ?? []) as [string, unknown][]) {
    if (isUnread(fields) || !isRecord(fields)) return true;
    if (isSet(fields.hooks) || namesCommand(fields.mcpServers)) return true;
  }
  return [values.mcpJson, values.manifest].some(
    (part) => isUnread(part) || (isRecord(part) && namesCommand(part.mcpServers))
  );
}

/** The folder and those above it up to the top of its repo, or the folder alone outside one. */
function upToRepoTop(folder: string): string[] {
  const from = path.resolve(folder);
  const passed: string[] = [];
  for (let at = from; ; at = path.dirname(at)) {
    passed.push(at);
    if (lstatSync(path.join(at, '.git'), { throwIfNoEntry: false }) !== undefined) return passed;
    if (path.dirname(at) === at) return [from];
  }
}

/**
 * Whether anything in these folders can start a command or a local tool server by itself. Claude
 * Code also reads skills, commands and `.mcp.json` from the folders above, up to the top of the
 * repo, so those count too.
 *
 * @param folders - The folders a turn works in.
 */
export function foldersStartWork(folders: readonly string[]): boolean {
  try {
    return [...new Set(folders.flatMap(upToRepoTop))].some(startsIn);
  } catch {
    return true;
  }
}
