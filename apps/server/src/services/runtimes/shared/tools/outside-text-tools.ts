/**
 * Which tool calls inside an agent's own runtime hand its turn someone else's text (DOR-3969,
 * spec §4.7): a web page, a search result, an answer from another MCP server. Such a call marks the
 * turn as one that read outside text (`markRunningTurnOutsider`), so a send, a destructive action
 * or a room post later in that turn carries the mark.
 *
 * Two places ask: Claude Code's `PreToolUse` hook, before the tool runs (`outside-text-hook.ts`),
 * and the stream every runtime's turn passes through (`record-tool-use.ts`), as the call
 * starts, for Codex, OpenCode and Doe, which have no hook that runs first.
 *
 * DorkOS's own tools, its connected-app tools included, are never answered here: the server marks
 * those itself when they return outside text (`core/capabilities/dorkos-tool-reads.ts`).
 *
 * Local tools mark by what they are handed (DOR-5236, DOR-5240): a shell command that fetches from
 * the network, runs a script file that does, or names a file in a folder of outside files
 * (`shell-outside-text.ts`), a file read in one of those
 * folders, and a search that reaches one (`outside-file-places.ts`). An input that cannot be read
 * counts as reading outside text. Everything else they do stays unmarked.
 *
 * OpenCode spells another server's tool `server_tool`, with no marker, so there every tool that is
 * not one of its own known local tools marks: an unknown name, or none, fails closed.
 *
 * An MCP read also names the endpoint its server ran as (spec `fewer-asks` §7.2), so a read of a
 * trusted `mcp-server` entry is matched by that endpoint and never by its name alone. The endpoint
 * is the one this turn's own launch reported. A turn opens its capture when its stream starts
 * ({@link openMcpCaptureTurn}) and closes it when the stream ends; an answer that lands after, or
 * under a turn that is no longer the chat's open one, records nothing. Nothing is keyed by folder
 * and nothing survives a restart. Only Claude Code and Doe record a capture; any other runtime's
 * MCP read finds none, so it is never trusted. What a launch records, and the fingerprint itself,
 * live in `../mcp-endpoints/mcp-endpoint-capture.ts`.
 *
 * @module services/runtimes/shared/tools/outside-text-tools
 */
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import { DORKOS_CONNECTIONS_SERVER_NAME } from '@dorkos/shared/global-mcp-schemas';
import {
  CLAUDE_CODE_DORKOS_TOOL_PREFIX,
  CODEX_DORKOS_TOOL_PREFIX,
  OPENCODE_DORKOS_TOOL_PREFIX,
} from '../../../core/tool-names/tool-names.js';
import {
  globsKeepIgnores,
  outsideFileTests,
  type CallPlace,
  type SearchWalk,
} from './outside-file-places.js';
import path from 'node:path';
import { expandTilde } from '../../../../lib/boundary.js';
import { commandReadsOutsideText, shellCommandOf } from './shell-outside-text.js';
import type * as ClearedFileReads from './cleared-file-reads.js';

/** What a call that marks read, named for the mark record (`outside-text-source.ts`). */
export { outsideTextSourceOf } from './outside-text-source.js';

/**
 * A chat's first id, from any id it goes by. Startup hands over the session registry's own;
 * until then each id stands for itself, so a launch recorded under one id and a read under
 * another find no capture, and the read marks.
 */
let primaryOf: (sessionId: string) => string = (sessionId) => sessionId;

/**
 * Hand over how a chat's ids map to its first id. Called once at startup.
 *
 * @param resolve - The session registry's `primaryOf`; `undefined` puts back each id as itself.
 */
export function setMcpCaptureSessionKeys(
  resolve: ((sessionId: string) => string) | undefined
): void {
  primaryOf = resolve ?? ((sessionId) => sessionId);
}

/** The runtimes whose launches report their MCP servers' configs. */
export type McpCapturingRuntime = 'claude-code' | 'doe';

/** What one turn's launch reported. */
export interface TurnCapture {
  /** The runtime that recorded it; `undefined` until a launch answers. */
  runtime?: McpCapturingRuntime;
  /** Every server the launch named, with or without a config. */
  names: Set<string>;
  /** Server name → endpoint fingerprint. */
  endpoints: Map<string, string>;
  /** A runtime's own tool name → the server it calls, where tool names don't spell the server. */
  tools: Map<string, string>;
  /** Launches asked so far, and the newest whose answer was recorded. */
  launches: number;
  recorded: number;
}

/** The most open captures; far above the turns one computer runs at once. */
const MAX_TURNS = 10_000;

/** Chat (first id) → its open turn's capture. */
const turns = new Map<string, TurnCapture>();

/**
 * Open a chat's turn capture, replacing any the chat had open. Called when a turn's stream starts.
 *
 * @param sessionId - The chat.
 * @returns Close it: called when the turn's stream ends. A later turn's capture is left alone.
 */
export function openMcpCaptureTurn(sessionId: string): () => void {
  const key = primaryOf(sessionId);
  const turn: TurnCapture = {
    names: new Set(),
    endpoints: new Map(),
    tools: new Map(),
    launches: 0,
    recorded: 0,
  };
  turns.delete(key);
  turns.set(key, turn);
  if (turns.size > MAX_TURNS) turns.delete(turns.keys().next().value!);
  return () => {
    if (turns.get(key) === turn) turns.delete(key);
  };
}

/**
 * The open turn capture of a chat, for a launch to record into, or `undefined` when no turn is
 * open (a warm-up with no turn records nothing).
 *
 * @param sessionId - The chat the launch runs.
 * @returns The capture, and whether it is still the chat's open one.
 */
export function openMcpTurnOf(
  sessionId: string
): { turn: TurnCapture; isOpen: () => boolean } | undefined {
  const key = primaryOf(sessionId);
  const turn = turns.get(key);
  return turn ? { turn, isOpen: () => turns.get(key) === turn } : undefined;
}

/** How Claude Code spells a server's name inside a tool's name. */
function claudeToolNameOf(server: string): string {
  return server.replace(/[^a-zA-Z0-9_-]/g, '_');
}

/** The one server a read names in this turn, or `undefined` when none, or more than one, fits. */
function mcpServerOf(turn: TurnCapture, source: Extract<ReadMarkSource, { kind: 'mcp' }>) {
  if (turn.runtime === 'doe') return source.tool ? turn.tools.get(source.tool) : undefined;
  const named = source.server;
  if (!named) return undefined;
  // A tool name spells the server with its other characters as `_`: two servers that spell alike
  // can't be told apart, so neither is named.
  const fits = [...turn.names].filter((name) => name === named || claudeToolNameOf(name) === named);
  return fits.length === 1 ? fits[0] : undefined;
}

/**
 * A read's source with the endpoint this turn's launch reported for its server, for the
 * trusted-source check. Any endpoint the caller brought is dropped first. A source that is not an
 * MCP read, a runtime with no capture, a turn whose launch has not answered, a server with no
 * config, or one the read can't name for sure, comes back with no endpoint. Never throws.
 *
 * @param runtime - The runtime the read ran on.
 * @param sessionId - The chat.
 * @param source - What the read read.
 */
export function withMcpEndpoint(
  runtime: string,
  sessionId: string,
  source: ReadMarkSource
): ReadMarkSource {
  if (source.kind !== 'mcp') return source;
  try {
    const { endpoint: _brought, ...bare } = source;
    const turn = turns.get(primaryOf(sessionId));
    if (!turn || turn.runtime === undefined || turn.runtime !== runtime) return bare;
    const server = mcpServerOf(turn, bare);
    if (!server) return bare;
    const endpoint = turn.endpoints.get(server);
    return { ...bare, server, ...(endpoint ? { endpoint } : {}) };
  } catch {
    // A read that can't be looked up names no server, so nothing can trust it.
    return { kind: 'mcp' };
  }
}

/**
 * Forget every open turn capture.
 *
 * @internal Exported for testing.
 */
export function clearMcpCaptureTurns(): void {
  turns.clear();
}

/** Claude Code's tools that bring in outside text: a page, a web search, an MCP server's resource. */
const CLAUDE_CODE_OUTSIDE_TOOLS: ReadonlySet<string> = new Set([
  'WebFetch',
  'WebSearch',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
]);

/** How Claude Code and Codex spell a tool on DorkOS's connected-app server, which marks its own reads. */
const CONNECTIONS_PREFIX = `mcp__${DORKOS_CONNECTIONS_SERVER_NAME}__`;

/**
 * The `matcher` Claude Code's hook is registered under. It carries `^`, so the CLI reads it as a
 * regular expression rather than a list of exact names (`CLASSIFIER_CONTEXT_MATCHER`'s TSDoc has
 * the rule). It is wider than the answer on purpose: {@link toolReadsOutsideText} leaves DorkOS's
 * own tools out, and a matcher too narrow would fail with no symptom.
 */
export const CLAUDE_CODE_OUTSIDE_TEXT_MATCHER =
  '^(WebFetch|WebSearch|ListMcpResourcesTool|ReadMcpResourceTool|Bash|Read|Grep|Edit|MultiEdit|Glob)$|^mcp__';

/** Codex's tool that searches the web. Codex has no page fetch of its own. */
const CODEX_WEB_SEARCH = 'WebSearch';

/**
 * OpenCode's own tools that only touch this computer, or run nothing by themselves, so their name
 * alone never marks (`bash`, `read` and `grep` still mark by their input). Not `task`: a helper it
 * starts may read anything, so starting one marks.
 */
const OPENCODE_LOCAL_TOOLS: ReadonlySet<string> = new Set([
  'bash',
  'read',
  'write',
  'edit',
  'multiedit',
  'patch',
  'apply_patch',
  'list',
  'glob',
  'grep',
  'lsp',
  'todowrite',
  'todoread',
  'skill',
  'question',
  'invalid',
]);

/** Doe's page fetch, and the prefix it gives another server's tools (`mcpAlias`). */
const DOE_WEB_FETCH = 'web_fetch';
const DOE_MCP_PREFIX = 'mcp_';
const DOE_CONNECTIONS_PREFIX = `mcp_${DORKOS_CONNECTIONS_SERVER_NAME}_`;

/** Each runtime's shell tool, which marks by the command it runs. Doe has none. */
const SHELL_TOOLS: Readonly<Record<string, string>> = {
  'claude-code': 'Bash',
  codex: 'Shell',
  opencode: 'bash',
};

/** Each runtime's file reads, and the input field naming the file: they mark in a folder of outside files. */
const FILE_READ_TOOLS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'claude-code': { Read: 'file_path' },
  opencode: { read: 'filePath' },
  doe: { read: 'path' },
};

/**
 * Each runtime's searches, the input field naming where they start (the working folder when it is
 * left out), and how they walk the tree: they mark when that folder holds outside files or has a
 * folder of them below it that the search enters. Claude Code's `Grep` and OpenCode's `grep` run
 * `rg --hidden`, which honours ignore files; Doe's `search` leaves hidden folders out. Codex reads
 * and searches through its shell.
 */
const SEARCH_TOOLS: Readonly<
  Record<string, Readonly<Record<string, { field: string; walk: SearchWalk; globs?: string }>>>
> = {
  'claude-code': {
    Grep: { field: 'path', walk: { skipsHidden: false, ignoreFiles: true }, globs: 'glob' },
  },
  opencode: {
    grep: { field: 'path', walk: { skipsHidden: false, ignoreFiles: true }, globs: 'include' },
  },
  doe: { search: { field: 'path', walk: { skipsHidden: true, ignoreFiles: false } } },
};

/** How a search tool walks for this input: a glob that includes paths reads past ignore files. */
function walkOf(
  search: { walk: SearchWalk; globs?: string },
  fields: Record<string, unknown>
): SearchWalk {
  const given = search.globs === undefined ? undefined : fields[search.globs];
  if (given === undefined || !search.walk.ignoreFiles) return search.walk;
  const globs = typeof given === 'string' ? given.split(/\s+/).filter(Boolean) : null;
  return { ...search.walk, ignoreFiles: globs !== null && globsKeepIgnores(globs) };
}

/** An input that cannot be judged, which counts as reading outside text. */
const UNREADABLE = Symbol('unreadable input');

/** What a tool's input is: an object, the text it came as when that is not JSON, or unreadable. */
function parsedInput(input: unknown): unknown {
  if (typeof input !== 'string') return input;
  try {
    return JSON.parse(input) as unknown;
  } catch {
    // Text that opens like JSON and does not parse cannot be judged.
    return /^\s*[{[]/.test(input) ? UNREADABLE : input;
  }
}

/** Whether a local tool's input hands the turn outside text: a fetching command, an outside file. */
function inputReadsOutsideText(
  runtime: string,
  toolName: string,
  input: unknown,
  given: CallPlace
): boolean {
  const isShell = SHELL_TOOLS[runtime] === toolName;
  const readField = FILE_READ_TOOLS[runtime]?.[toolName];
  const search = SEARCH_TOOLS[runtime]?.[toolName];
  if (!isShell && readField === undefined && search === undefined) return false;
  const parsed = parsedInput(input);
  if (parsed === UNREADABLE) return true;
  const place = runtime === 'claude-code' ? { ...given, claudeCode: true } : given;
  if (isShell) {
    const shell = shellCommandOf(parsed);
    // A shell call with no command to read cannot be judged.
    if (shell === undefined) return true;
    if (!shell.cwd) return commandReadsOutsideText(shell.command, place);
    // A command run from a folder of outside files reads them by their bare names.
    if (outsideFileTests(place).holds(shell.cwd)) return true;
    return commandReadsOutsideText(shell.command, { ...place, cwd: shell.cwd });
  }
  const fields = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  if (readField !== undefined) {
    const target = fields[readField];
    return typeof target === 'string' && outsideFileTests(place).holds(target);
  }
  const root = fields[search!.field];
  const start = typeof root === 'string' && root ? root : '.';
  return outsideFileTests(place).searchReaches(start, walkOf(search!, fields));
}

/**
 * Edits that hand the model the file they change (its lines, around the edit), and the input field
 * naming it: for a cleared chat they read the file (`cleared-file-reads.ts`), as a read does.
 */
const EDIT_TOOLS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'claude-code': { Edit: 'file_path', MultiEdit: 'file_path' },
  opencode: { edit: 'filePath', multiedit: 'filePath' },
};

/** File listings, whose names a launcher can write words into, and the field naming their root. */
const LIST_TOOLS: Readonly<Record<string, Readonly<Record<string, { field: string }>>>> = {
  'claude-code': { Glob: { field: 'path' } },
  opencode: { glob: { field: 'path' }, list: { field: 'path' } },
};

/**
 * The paths a local tool call reads, for a check that needs the files themselves rather than the
 * folders they sit in (`cleared-file-reads.ts`): a file read's file, a search's root, a shell
 * command's working folder and every path it spells. `unsure` when the input cannot be read, a
 * relative path has no folder to resolve against, or a command builds a path when it runs.
 * `undefined` for a call that reads no files by its input.
 *
 * @param runtime - The runtime's type.
 * @param toolName - The tool's name as that runtime reported it.
 * @param input - The call's input, as an object or its JSON text.
 * @param cwd - The turn's working folder, when known.
 */
export function localReadTargetsOf(
  runtime: string,
  toolName: string,
  input: unknown,
  cwd: string | undefined
): { files: string[]; roots: string[] } | 'unsure' | undefined {
  const isShell = SHELL_TOOLS[runtime] === toolName;
  const readField = FILE_READ_TOOLS[runtime]?.[toolName] ?? EDIT_TOOLS[runtime]?.[toolName];
  const search = SEARCH_TOOLS[runtime]?.[toolName] ?? LIST_TOOLS[runtime]?.[toolName];
  if (!isShell && readField === undefined && search === undefined) return undefined;
  const parsed = parsedInput(input);
  if (parsed === UNREADABLE || input === undefined) return 'unsure';
  const resolve = (target: string, base: string | undefined) => {
    const named = expandTilde(target);
    return path.isAbsolute(named) ? path.resolve(named) : base ? path.resolve(base, named) : null;
  };
  if (isShell) {
    const shell = shellCommandOf(parsed);
    const base = shell?.cwd ?? cwd;
    if (!shell || !base) return 'unsure';
    const roots = [base];
    for (const token of shell.command.split(/[\s|;&<>()=:,]+/)) {
      const word = token.replace(/^['"]+|['"]+$/g, '');
      // A path built when the command runs cannot be known before it does.
      if (/[$`]/.test(word) || /^~[^/]/.test(word)) return 'unsure';
      if (!/^[~/]/.test(word) && !word.split(/[\\/]/).includes('..')) continue;
      const fixed = word.split(/[*?[{]/)[0]!;
      const root = resolve(fixed === '' ? '.' : fixed, base);
      if (root === null) return 'unsure';
      roots.push(fixed === word ? root : path.dirname(root));
    }
    return { files: [], roots };
  }
  const fields = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const given = fields[readField ?? search!.field];
  if (readField !== undefined) {
    const file = typeof given === 'string' && given ? resolve(given, cwd) : null;
    return file === null ? 'unsure' : { files: [file], roots: [] };
  }
  const root = resolve(typeof given === 'string' && given ? given : '.', cwd);
  return root === null ? 'unsure' : { files: [], roots: [root] };
}

/** The cleared-chat checks this module asks, as `cleared-file-reads.ts` hands them in. */
export type ClearedFileChecks = Pick<
  typeof ClearedFileReads,
  'clearedReadOwedOf' | 'instructionFilesChangedSince' | 'readTargetsChangedSince'
>;

/**
 * The cleared-chat checks, reached through this port rather than an import so the computer
 * side's import closure holds (`scripts/computer-closure`). `cleared-file-reads.ts` registers them
 * when it loads, which the boot does; with none registered, as before the boot wires its lookup,
 * no chat reads as cleared.
 */
let cleared: ClearedFileChecks | undefined;

/**
 * Hand in the cleared-chat checks, or `undefined` to drop them. Called by `cleared-file-reads.ts`
 * as it loads.
 *
 * @param next - The checks.
 */
export function setClearedFileChecks(next: ClearedFileChecks | undefined): void {
  cleared = next;
}

/**
 * The launcher sources a local tool call of a chat a person cleared of its launcher's mark carries
 * (`cleared-file-reads.ts`): every one when the call may read a file that changed since the
 * launcher first took outside words, none otherwise, and none for a chat that was not cleared or a
 * call that reads no files by its input. Never throws.
 *
 * @param runtime - The runtime's type.
 * @param sessionId - The chat making the call, by the id it runs under.
 * @param toolName - The tool's name as that runtime reported it.
 * @param input - The call's input, as an object or its JSON text.
 * @param cwd - The turn's working folder, when known.
 */
export function clearedReadSources(
  runtime: string,
  sessionId: string,
  toolName: string,
  input: unknown,
  cwd: string | undefined
): readonly ReadMarkSource[] {
  const owed = cleared?.clearedReadOwedOf(sessionId);
  if (owed === undefined) return [];
  if (owed === 'unreadable') return [{ kind: 'unknown' }];
  let targets: ReturnType<typeof localReadTargetsOf>;
  try {
    targets = localReadTargetsOf(runtime, toolName, input, cwd);
  } catch {
    targets = 'unsure';
  }
  if (targets === undefined) return [];
  if (targets === 'unsure' || owed.since === undefined) return owed.sources;
  return cleared!.readTargetsChangedSince(targets, owed.since) ? owed.sources : [];
}

/**
 * The launcher sources a turn of a chat a person cleared carries from the files a runtime loads on
 * its own (`instructionFilesChangedSince`, Security M2): every one when any of them changed since
 * the launcher first took outside words, or when that time is unknown; none for a chat that was
 * not cleared. Asked as each of the chat's turns starts. Never throws.
 *
 * @param sessionId - The chat, by the id the turn runs under.
 * @param cwd - The turn's working folder, when known.
 * @param home - The agent's home, when known.
 */
export function clearedInstructionSources(
  sessionId: string,
  cwd: string | undefined,
  home: string | undefined
): readonly ReadMarkSource[] {
  const owed = cleared?.clearedReadOwedOf(sessionId);
  if (owed === undefined) return [];
  if (owed === 'unreadable') return [{ kind: 'unknown' }];
  if (owed.since === undefined || !cwd || !home) return owed.sources;
  try {
    return cleared!.instructionFilesChangedSince(cwd, home, owed.since, owed.claudeRoot)
      ? owed.sources
      : [];
  } catch {
    return owed.sources;
  }
}

/** Where a call that may read an agent's marked file runs. */
export interface MarkedFileReader extends CallPlace {
  /** False when the turn's home could not be looked up, so no source counts as trusted. */
  mayTrust?: false;
}

/** Marks a turn whose call reads an agent's file that carries a mark (`marked-file-reads.ts`). */
export type MarkedFileReadNote = (
  runtime: string,
  sessionId: string,
  toolName: string,
  input: unknown,
  place: MarkedFileReader
) => void;
let markedFileRead: MarkedFileReadNote | undefined;

/**
 * Hand over what marks such a turn (startup), or `undefined` for none.
 *
 * @param next - The check, which places the mark itself.
 */
export function setMarkedFileReadNote(next: MarkedFileReadNote | undefined): void {
  markedFileRead = next;
}

/**
 * Mark the turn when this call reads an agent's file that carries a mark, as the chat the mark came
 * from would. Throws when the mark cannot be placed, so the caller can refuse the call.
 *
 * @param runtime - The runtime's type.
 * @param sessionId - The chat making the call, by the id it runs under.
 * @param toolName - The tool's name as that runtime reported it.
 * @param input - The call's input, as an object or its JSON text.
 * @param place - Where the call runs, and the agent it acts as.
 */
export function noteMarkedFileRead(
  runtime: string,
  sessionId: string,
  toolName: string,
  input: unknown,
  place: MarkedFileReader
): void {
  markedFileRead?.(runtime, sessionId, toolName, input, place);
}

/** The kind of local call a tool makes, by its name; `undefined` for one that reads no files. */
export function localCallKind(
  runtime: string,
  toolName: string
): 'shell' | 'file' | 'search' | 'list' | undefined {
  if (SHELL_TOOLS[runtime] === toolName) return 'shell';
  if (FILE_READ_TOOLS[runtime]?.[toolName] ?? EDIT_TOOLS[runtime]?.[toolName]) return 'file';
  if (SEARCH_TOOLS[runtime]?.[toolName]) return 'search';
  return LIST_TOOLS[runtime]?.[toolName] ? 'list' : undefined;
}

/** Whether an `mcp__server__tool` name is another server's: neither DorkOS's own nor its connected apps'. */
function isOtherServerTool(toolName: string, dorkosPrefix: string): boolean {
  return (
    toolName.startsWith('mcp__') &&
    !toolName.startsWith(dorkosPrefix) &&
    !toolName.startsWith(CONNECTIONS_PREFIX)
  );
}

/**
 * Whether a tool call, as this runtime names it, hands the turn someone else's text.
 *
 * @param runtime - The runtime's type.
 * @param toolName - The tool's name as that runtime reported it.
 * @param input - The call's input, as an object or its JSON text. Without it only the name decides,
 *   so a shell command or a file read is not marked until its input is known.
 * @param place - Where the call runs, so a file in the agent's own folder stays unmarked.
 */
export function toolReadsOutsideText(
  runtime: string,
  toolName: string,
  input?: unknown,
  place: CallPlace = {}
): boolean {
  if (toolReadsByName(runtime, toolName)) return true;
  return input !== undefined && inputReadsOutsideText(runtime, toolName, input, place);
}

/** Whether the tool's name alone says it reads outside text. */
function toolReadsByName(runtime: string, toolName: string): boolean {
  switch (runtime) {
    case 'claude-code':
      return (
        CLAUDE_CODE_OUTSIDE_TOOLS.has(toolName) ||
        isOtherServerTool(toolName, CLAUDE_CODE_DORKOS_TOOL_PREFIX)
      );
    case 'codex':
      return toolName === CODEX_WEB_SEARCH || isOtherServerTool(toolName, CODEX_DORKOS_TOOL_PREFIX);
    case 'opencode':
      return (
        !OPENCODE_LOCAL_TOOLS.has(toolName) && !toolName.startsWith(OPENCODE_DORKOS_TOOL_PREFIX)
      );
    case 'doe':
      return (
        toolName === DOE_WEB_FETCH ||
        (toolName.startsWith(DOE_MCP_PREFIX) && !toolName.startsWith(DOE_CONNECTIONS_PREFIX))
      );
    default:
      return false;
  }
}
