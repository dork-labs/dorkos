/**
 * What a runtime's own tool call that reads outside text read, named for the mark record (spec
 * `fewer-asks` §5.1): a web page, another MCP server, a shell command that reached the network, or
 * a file in a folder of outside files. `outside-text-tools.ts` decides WHETHER a call marks; this
 * only names the source once it does, and never changes that answer.
 *
 * Names only. A shell command gives its first word (two for `git fetch`, `gh pr` and the like), the
 * host it reached and a repo as `owner/name` when it names one; a page gives its host; a file gives
 * the kind of folder. Never the arguments, the file's name or the full address. Anything that
 * cannot be read is `unknown`, with the tool's name.
 *
 * @module services/runtimes/shared/tools/outside-text-source
 */
import os from 'node:os';
import { PROJECTED_ATTACHMENTS_ROOT } from '@dorkos/shared/room-attachment-paths';
import { expandTilde } from '../../../../lib/boundary.js';
import type { OutsideFilePlace, ReadMarkSource } from '@dorkos/shared/computer-records';
import { commandOf, readCommand } from '../../claude-code/shell-guard/shell-command.js';
import type { ShellSegment } from '../../claude-code/shell-guard/shell-words.js';
import { segmentFetches } from './shell-network-commands.js';
import { shellCommandOf } from './shell-outside-text.js';

/** Each runtime's web tools. */
const WEB_TOOLS: ReadonlySet<string> = new Set(['WebFetch', 'WebSearch', 'web_fetch']);

/** Claude Code's tools that read another MCP server's resources. */
const MCP_RESOURCE_TOOLS: ReadonlySet<string> = new Set([
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
]);

/** Each runtime's shell tool. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'Shell', 'bash']);

/** Each runtime's file reads and searches, and the input fields that name their path. */
const FILE_TOOLS: Readonly<Record<string, readonly string[]>> = {
  Read: ['file_path'],
  read: ['filePath', 'path'],
  Grep: ['path'],
  grep: ['path'],
  search: ['path'],
};

/** Programs whose second word says what they did: `git fetch`, `gh pr`, `npm view`. */
const TWO_WORD_PROGRAMS: ReadonlySet<string> = new Set([
  'git',
  'gh',
  'glab',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'docker',
  'brew',
  'pip',
  'pip3',
  'cargo',
  'go',
]);

/** Hosts whose address path starts with `owner/name`. */
const REPO_HOSTS: ReadonlySet<string> = new Set(['github.com', 'gitlab.com', 'bitbucket.org']);

/** A web address in a word. */
const URL_IN_WORD = /^(?:git\+)?(?:https?|wss?|ftp|ssh|git):\/\/[^\s'"]+/i;

/** An scp-style git address: `git@github.com:owner/name.git`. */
const SCP_ADDRESS = /^[\w.-]+@([\w.-]+):([\w.-]+\/[\w.-]+?)(?:\.git)?$/;

/** A repo spelled `owner/name`. */
const REPO = /^[\w.-]+\/[\w.-]+$/;

/** A subcommand word: a plain lowercase name. */
const SUBCOMMAND = /^[a-z][a-z0-9-]{0,30}$/;

/** What a call's input is, parsed when it came as JSON text. */
function parsed(input: unknown): unknown {
  if (typeof input !== 'string') return input;
  try {
    return JSON.parse(input) as unknown;
  } catch {
    return input;
  }
}

/** One field of an object input, when it is a string. */
function field(input: unknown, name: string): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const value = (input as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : undefined;
}

/** A web address's host and, on a code host, its `owner/name`. */
function addressOf(text: string): { host?: string; repo?: string } {
  try {
    const url = new URL(text.replace(/^git\+/i, ''));
    const host = url.hostname.toLowerCase();
    if (!host) return {};
    const [owner, name] = url.pathname.split('/').filter(Boolean);
    const repo = owner && name ? `${owner}/${name.replace(/\.git$/, '')}` : undefined;
    return { host, ...(REPO_HOSTS.has(host) && repo && REPO.test(repo) ? { repo } : {}) };
  } catch {
    return {};
  }
}

/**
 * The kind of folder of outside files a path or a command names, when it plainly names one.
 *
 * @param text - A path, or a command line.
 */
function outsideFilePlaceIn(text: string): OutsideFilePlace | undefined {
  if (text.includes(PROJECTED_ATTACHMENTS_ROOT) || /[\\/]\.dork[\\/]rooms[\\/]/.test(text)) {
    return 'room-attachments';
  }
  if (/[\\/]Downloads(?:[\\/]|\b)/.test(text)) return 'downloads';
  const tmp = os.tmpdir();
  if (
    text.includes(tmp) ||
    /\$\{?TMPDIR\b|(?:^|[\s'"=:])\/(?:private\/)?(?:var\/)?tmp(?:[\\/]|\b)|\/var\/folders\//.test(
      text
    )
  ) {
    return 'temp';
  }
  return undefined;
}

/** A shell command's verb, host and repo, from the one segment that reaches the network. */
function networkSource(segment: ShellSegment, tool: string): ReadMarkSource {
  const { verb: raw, args } = commandOf(segment);
  const program = raw
    .split(/[\\/]/)
    .pop()!
    .toLowerCase()
    .replace(/\.exe$/, '');
  // Only a subcommand in first place: past a flag, the next word may be its value (a folder).
  const subcommand = TWO_WORD_PROGRAMS.has(program) ? args[0] : undefined;
  const verb =
    subcommand !== undefined && SUBCOMMAND.test(subcommand) ? `${program} ${subcommand}` : program;
  let host: string | undefined;
  let repo: string | undefined;
  for (const word of segment.words) {
    const scp = SCP_ADDRESS.exec(word);
    const scpHost = scp?.[1]?.toLowerCase();
    // Past a code host, an scp path is a file's, never a repo.
    const found = scpHost
      ? { host: scpHost, ...(REPO_HOSTS.has(scpHost) ? { repo: scp![2] } : {}) }
      : URL_IN_WORD.test(word)
        ? addressOf(word)
        : {};
    host ??= found.host;
    repo ??= found.repo;
  }
  if (program === 'gh') {
    host ??= 'github.com';
    const flag = args.findIndex((arg) => arg === '-R' || arg === '--repo');
    const named =
      flag === -1 ? args.find((arg) => arg.startsWith('--repo='))?.slice(7) : args[flag + 1];
    if (named && REPO.test(named)) repo ??= named;
  }
  return {
    kind: 'shell-network',
    tool,
    ...(verb ? { verb } : {}),
    ...(host ? { host } : {}),
    ...(repo ? { repo } : {}),
  };
}

/**
 * What a shell command that reads outside text read: the network, when one of its commands reaches
 * it, else the folder of outside files it plainly names, else unknown (a script that fetches, run
 * by name; a path that reaches a folder of outside files without naming it).
 *
 * @param command - The command line.
 * @param tool - The shell tool's name, or what ran it.
 * @param cwd - Where it runs, when known.
 */
export function shellOutsideSource(command: string, tool: string, cwd?: string): ReadMarkSource {
  try {
    const read = readCommand(command, { cwd: cwd ?? '/', home: expandTilde('~'), env: {} });
    const fetching = read.segments.find(({ segment }) => segmentFetches(segment));
    if (fetching) return networkSource(fetching.segment, tool);
    const place = outsideFilePlaceIn(command);
    return place ? { kind: 'file-place', tool, place } : { kind: 'unknown', tool };
  } catch {
    return { kind: 'unknown', tool };
  }
}

/** A file read's or a search's folder of outside files, from the path its input names. */
function fileSource(toolName: string, input: unknown): ReadMarkSource {
  const paths = (FILE_TOOLS[toolName] ?? []).map((name) => field(input, name));
  const place = paths.map((named) => (named ? outsideFilePlaceIn(named) : undefined)).find(Boolean);
  return { kind: 'file-place', tool: toolName, ...(place ? { place } : {}) };
}

/** The server an `mcp__server__tool` name, or a resource tool's input, names. */
function serverOf(toolName: string, input: unknown): string | undefined {
  if (toolName.startsWith('mcp__')) return toolName.split('__')[1] || undefined;
  return field(input, 'server');
}

/**
 * What a runtime's own tool call read, given that it reads outside text
 * (`toolReadsOutsideText` said so). Never throws: a call that cannot be read is `unknown`.
 *
 * @param runtime - The runtime's type.
 * @param toolName - The tool's name as that runtime reported it.
 * @param input - The call's input, as an object or its JSON text, when known.
 * @param cwd - Where the call runs, when known.
 */
export function outsideTextSourceOf(
  runtime: string,
  toolName: string,
  input?: unknown,
  cwd?: string
): ReadMarkSource {
  try {
    const value = parsed(input);
    if (WEB_TOOLS.has(toolName)) {
      const url = field(value, 'url');
      const host = url ? addressOf(url).host : undefined;
      return { kind: 'web', tool: toolName, ...(host ? { host } : {}) };
    }
    if (MCP_RESOURCE_TOOLS.has(toolName) || toolName.startsWith('mcp__')) {
      const server = serverOf(toolName, value);
      return { kind: 'mcp', tool: toolName, ...(server ? { server } : {}) };
    }
    if (SHELL_TOOLS.has(toolName)) {
      const shell = shellCommandOf(value);
      if (!shell) return { kind: 'unknown', tool: toolName };
      return shellOutsideSource(shell.command, toolName, shell.cwd ?? cwd);
    }
    if (FILE_TOOLS[toolName]) return fileSource(toolName, value);
    // Doe's other servers (`mcp_<server>_<tool>`) and OpenCode's (`<server>_<tool>`): the split
    // between server and tool cannot be told, so only the tool's name is kept. OpenCode's `task`
    // starts a helper, which may read anything.
    if (
      (runtime === 'doe' && toolName.startsWith('mcp_')) ||
      (runtime === 'opencode' && toolName !== 'task')
    ) {
      return { kind: 'mcp', tool: toolName };
    }
    return { kind: 'unknown', tool: toolName };
  } catch {
    return { kind: 'unknown', tool: toolName };
  }
}
