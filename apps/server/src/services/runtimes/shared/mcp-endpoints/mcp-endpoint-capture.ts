/**
 * An MCP server's endpoint, as a trusted `mcp-server` entry is bound to it (spec `fewer-asks`
 * §7.2): a SHA-256 fingerprint over the exact address or command a server runs as, the same
 * endpoint in words for the add card, and which endpoint each server a turn can call ran as,
 * captured from that turn's own launch. A read of a trusted `mcp-server` entry is matched by its
 * endpoint and never by its name alone.
 *
 * ## The fingerprint's inputs
 *
 * Canonical JSON, fields in a fixed order:
 *
 * - `http` and `sse`: `{ type, url }`, the address parsed, its host lowercased and any sign-in part
 *   (`user:pass@`) removed.
 * - `stdio`: `{ type: 'stdio', command, args, cwd, env }`. `command` is the absolute path the
 *   command resolves to (a bare name through the `PATH` the server starts with); `cwd` is the folder
 *   it starts in; `env` is every variable, names and values, sorted by name. A command that does not
 *   resolve, or a stdio server whose folder is not known, has no fingerprint.
 *
 * A bare name is looked up the way the runtime's own start looks it up: through the config's
 * `PATH`, else this process's. Doe starts a server with only its config's variables, so a Doe
 * server with a bare command and no `PATH` of its own has no fingerprint. A lookup that meets a
 * `PATH` folder that is not absolute before it finds the command has none either. A Claude Code
 * launch whose folder settings set `PATH` reports no stdio config at all (`launch-probes.ts`).
 *
 * A config whose address, command, arguments, folder or variable values name a variable
 * (`${NAME}`) has no fingerprint: Claude Code fills those in at launch, so what runs is not what
 * the config spells.
 *
 * A different address, command, argument, folder or variable is a different endpoint. Only the hex
 * leaves the fingerprint: an environment variable's value is never kept, logged or shown. The words
 * name each variable, never its value, and an address's query parameters by name only; an
 * argument named like a key, token, secret or password shows without its value.
 *
 * ## What a launch records
 *
 * A turn opens its capture when its stream starts and closes it when the stream ends
 * (`shared/tools/outside-text-tools.ts` holds the open captures, and matches a read to its
 * server). A runtime asks for the open capture when it launches the turn ({@link mcpCaptureFor})
 * and records into it what its launch reported. An answer that lands after its turn closed, or
 * under a turn that is no longer the chat's open one, records nothing.
 *
 * Only Claude Code and Doe record a capture. Doe connects only the servers DorkOS hands it, so each
 * counts as one DorkOS added; its tool names do not spell their server, so
 * {@link recordDoeMcpEndpoints} records each tool with the server it calls.
 *
 * ## Recent endpoints
 *
 * Every captured endpoint is also kept, bounded, as one a person may pick on the add card
 * (`core/permissions/mcp-trust/trusted-mcp-candidates.ts`). That list is never read by the trusted-source
 * check.
 *
 * @module services/runtimes/shared/mcp-endpoints/mcp-endpoint-capture
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { McpAppServerConnection } from '@dorkos/shared/agent-runtime';
import type { McpTrustCandidate } from '@dorkos/shared/permissions';
import {
  clearMcpCaptureTurns,
  openMcpTurnOf,
  type McpCapturingRuntime,
} from '../tools/outside-text-tools.js';

/** An MCP server's config, runtime-neutral: what a runtime reports or a store holds. */
export type McpEndpointConfig =
  | {
      transport: 'stdio';
      command: string;
      args?: readonly string[] | undefined;
      env?: Readonly<Record<string, string>> | undefined;
      /** The folder the config names, when it names one. */
      cwd?: string | undefined;
    }
  | { transport: 'http' | 'sse'; url: string };

/** An endpoint: its fingerprint, its words, and whether its code can change under it. */
export interface McpEndpoint {
  /** SHA-256, lowercase hex. */
  fingerprint: string;
  /** The endpoint in words, for a person. Variable names only. */
  words: McpTrustCandidate['endpoint'];
  /** A launcher that fetches a package with no exact version. */
  unpinned: boolean;
}

/** Launchers that fetch a package at start, and the version spellings that pin one exactly. */
const LAUNCHERS: ReadonlySet<string> = new Set(['npx', 'bunx', 'uvx', 'pipx']);

/** `name@1.2.3`, `@scope/name@1.2.3`, with an optional pre-release or build part. */
const NPM_PINNED = /^(?:@[^/@\s]+\/)?[^/@\s]+@v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/;

/** `name==1.2.3`, with optional extras. */
const PYPI_PINNED = /^[A-Za-z0-9][\w.-]*(?:\[[\w.,-]+\])?==\d+(?:\.\d+)*(?:[\w.+-]*)$/;

/** Flags whose next word names the package a launcher fetches. */
const PACKAGE_FLAGS: ReadonlySet<string> = new Set(['-p', '--package', '--from', '--spec']);

/** The address with no sign-in part and its host lowercased, or `undefined` when it isn't one. */
function plainUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    parsed.username = '';
    parsed.password = '';
    // `URL` lowercases the host already; said again so the rule does not rest on that.
    parsed.hostname = parsed.hostname.toLowerCase();
    return parsed.href;
  } catch {
    return undefined;
  }
}

/** What the card shows in place of a value it leaves out. */
const HIDDEN = '…';

/**
 * A plain address as the card shows it: its query keeps each parameter's name and never its value
 * (`?token=…&org=…`), and a fragment shows as `#…`. The fingerprint is over the whole address.
 */
function shownUrl(url: string): string {
  const parsed = new URL(url);
  const query = parsed.search.slice(1);
  const fragment = parsed.hash !== '';
  parsed.search = '';
  parsed.hash = '';
  const names = query
    .split('&')
    .filter((pair) => pair !== '')
    .map((pair) => (pair.includes('=') ? `${pair.slice(0, pair.indexOf('='))}=${HIDDEN}` : pair));
  return `${parsed.href}${names.length > 0 ? `?${names.join('&')}` : ''}${fragment ? `#${HIDDEN}` : ''}`;
}

/** A flag or `NAME=` whose value the card hides: one named like a key, token, secret or password. */
const SECRET_NAME = /key|token|secret|password/i;

/** Flags whose value is a request header, shown by the header's name only. */
const HEADER_FLAGS: ReadonlySet<string> = new Set(['-H', '--header']);

/** A header as the card shows it: `Authorization: …`. */
function shownHeader(value: string): string {
  const colon = value.indexOf(':');
  return colon < 0 ? HIDDEN : `${value.slice(0, colon + 1)} ${HIDDEN}`;
}

/**
 * Arguments as the card shows them: the value of a flag or `NAME=` named like a key, token, secret
 * or password (`--token=…`, `--api-key …`, `API_KEY=…`), a header flag's value past its name, and
 * an address's query values, each left out. Every other argument is shown as it is. The
 * fingerprint is over the arguments as they are.
 */
function shownArgs(args: readonly string[]): string[] {
  const shown: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!;
    const eq = word.indexOf('=');
    const flag = eq < 0 ? word : word.slice(0, eq);
    const name = flag.replace(/^-+/, '');
    if (eq > 0 && SECRET_NAME.test(name)) {
      shown.push(`${flag}=${HIDDEN}`);
      continue;
    }
    if (eq > 0 && HEADER_FLAGS.has(flag)) {
      shown.push(`${flag}=${shownHeader(word.slice(eq + 1))}`);
      continue;
    }
    const url = /^https?:\/\//i.test(word) ? plainUrl(word) : undefined;
    shown.push(url ? shownUrl(url) : word);
    const next = args[i + 1];
    if (eq >= 0 || !word.startsWith('-') || next === undefined || next.startsWith('-')) continue;
    if (SECRET_NAME.test(name)) {
      shown.push(HIDDEN);
      i++;
    } else if (HEADER_FLAGS.has(word)) {
      shown.push(shownHeader(next));
      i++;
    }
  }
  return shown;
}

/** Whether a path is a file this process may run. */
function runnable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * The absolute path a command runs as, or `undefined` when it can't be told: an absolute path as
 * it is, a relative one from the server's folder, a bare name through `PATH`.
 *
 * @param ownEnvOnly - The runtime starts the server with only its config's variables, so a bare
 *   name is looked up through the config's `PATH` alone.
 */
function resolvedCommand(
  command: string,
  cwd: string,
  env: Readonly<Record<string, string>> | undefined,
  ownEnvOnly: boolean
): string | undefined {
  if (command === '' || command.includes('\0')) return undefined;
  if (path.isAbsolute(command)) return runnable(command) ? path.normalize(command) : undefined;
  if (command.includes('/') || command.includes(path.sep)) {
    const file = path.resolve(cwd, command);
    return runnable(file) ? file : undefined;
  }
  // The server's own PATH when it sets one: a launch looks a bare name up there. Otherwise the
  // PATH this process hands a launch it starts; `env.ts` holds no PATH. A start that hands the
  // server only its config's variables has no other PATH to look in.
  // eslint-disable-next-line no-restricted-syntax -- the ambient lookup path a spawn searches
  const search = env?.PATH ?? (ownEnvOnly ? undefined : (process.env.PATH ?? ''));
  if (search === undefined) return undefined;
  for (const dir of search.split(path.delimiter)) {
    // An empty or relative folder is looked in from wherever the start runs: not told here.
    if (!dir || !path.isAbsolute(dir)) return undefined;
    const file = path.join(dir, command);
    if (runnable(file)) return file;
  }
  return undefined;
}

/** Whether a value names a variable a runtime fills in at launch (`${NAME}`). */
function namesVariable(value: string): boolean {
  return value.includes('${');
}

/** Whether a stdio config names a variable anywhere a launch fills one in. */
function stdioNamesVariable(config: Extract<McpEndpointConfig, { transport: 'stdio' }>): boolean {
  return (
    namesVariable(config.command) ||
    (config.args ?? []).some(namesVariable) ||
    Object.values(config.env ?? {}).some(namesVariable) ||
    (config.cwd !== undefined && namesVariable(config.cwd))
  );
}

/**
 * Whether a launcher's package is fetched with no exact version. A launcher whose package can't be
 * found in its arguments counts as unpinned.
 */
function launchesUnpinned(command: string, args: readonly string[]): boolean {
  const name = path.basename(command);
  if (!LAUNCHERS.has(name)) return false;
  let rest = [...args];
  if (name === 'pipx') {
    const run = rest.indexOf('run');
    if (run < 0) return false;
    rest = rest.slice(run + 1);
  }
  const specs: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!;
    const [flag, inline] = word.split('=', 2) as [string, string | undefined];
    if (PACKAGE_FLAGS.has(flag)) {
      const value = inline ?? rest[++i];
      if (value) specs.push(value);
      continue;
    }
    if (word.startsWith('-')) continue;
    // The first plain word is the package, unless a flag already named it.
    if (specs.length === 0) specs.push(word);
    break;
  }
  if (specs.length === 0) return true;
  return specs.some((spec) => !NPM_PINNED.test(spec) && !PYPI_PINNED.test(spec));
}

/** SHA-256 hex of a value's JSON. */
function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/**
 * An MCP server's endpoint, or `undefined` when it has none that can be told apart: an address
 * that isn't `http(s)`, a command that doesn't resolve, a stdio server whose folder isn't known, a
 * config that names a variable a launch fills in.
 *
 * @param config - The server's config, as a runtime reported it or a store holds it.
 * @param startsIn - The folder a stdio server starts in when its config names none.
 * @param ownEnvOnly - The runtime starts a stdio server with only its config's variables (Doe).
 */
export function mcpEndpointOf(
  config: McpEndpointConfig,
  startsIn?: string | undefined,
  ownEnvOnly = false
): McpEndpoint | undefined {
  try {
    if (config.transport !== 'stdio') {
      if (namesVariable(config.url)) return undefined;
      const url = plainUrl(config.url);
      if (!url) return undefined;
      return {
        fingerprint: sha256({ type: config.transport, url }),
        words: { transport: config.transport, url: shownUrl(url) },
        unpinned: false,
      };
    }
    if (stdioNamesVariable(config)) return undefined;
    const cwd = config.cwd ?? startsIn;
    if (!cwd || !path.isAbsolute(cwd)) return undefined;
    const folder = path.resolve(cwd);
    const command = resolvedCommand(config.command, folder, config.env, ownEnvOnly);
    if (!command) return undefined;
    const args = [...(config.args ?? [])];
    const env = Object.entries(config.env ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return {
      fingerprint: sha256({ type: 'stdio', command, args, cwd: folder, env }),
      words: {
        transport: 'stdio',
        command,
        args: shownArgs(args),
        cwd: folder,
        envNames: env.map(([name]) => name),
      },
      unpinned: launchesUnpinned(command, args),
    };
  } catch {
    return undefined;
  }
}

/** One server a launch reported. */
export interface CapturedMcpServer {
  /** Its configured name. */
  name: string;
  /** Its config, when the launch reported one. A server with none has no endpoint. */
  config?: McpEndpointConfig | undefined;
  /** Where its config came from. */
  origin: McpTrustCandidate['origin'];
}

/** An endpoint seen in a launch lately, for the add card. */
export interface RecentMcpEndpoint {
  server: string;
  origin: McpTrustCandidate['origin'];
  endpoint: McpEndpoint;
}

/** The most recent endpoints kept. */
const MAX_RECENT = 100;

/** The runtimes that start a stdio server with only its config's variables (`doe/mcp.ts`). */
const OWN_ENV_ONLY: ReadonlySet<McpCapturingRuntime> = new Set(['doe']);

/** `[server, fingerprint]` → the endpoint, oldest first. */
const recent = new Map<string, RecentMcpEndpoint>();

/** Where one launch records what it reported. */
export interface McpCaptureHandle {
  /**
   * Record what the launch reported. Replaces what an earlier launch in the same turn recorded;
   * an answer older than one already recorded, or for a turn no longer open, records nothing.
   *
   * @param runtime - The runtime that launched.
   * @param servers - Every server the launch reported.
   * @param startsIn - The folder a stdio server starts in when its config names none.
   * @param tools - The runtime's own tool name → its server, for a runtime whose tool names don't
   *   spell the server.
   */
  record: (
    runtime: McpCapturingRuntime,
    servers: readonly CapturedMcpServer[],
    startsIn?: string,
    tools?: ReadonlyMap<string, string>
  ) => void;
}

/** Keep an endpoint as a recent one, newest last. */
function noteRecent(entry: RecentMcpEndpoint): void {
  const key = JSON.stringify([entry.server, entry.endpoint.fingerprint]);
  recent.delete(key);
  recent.set(key, entry);
  if (recent.size > MAX_RECENT) recent.delete(recent.keys().next().value!);
}

/**
 * The open turn capture of a chat, for a launch to record into, or `undefined` when no turn is
 * open (a warm-up with no turn records nothing).
 *
 * @param sessionId - The chat the launch runs.
 */
export function mcpCaptureFor(sessionId: string): McpCaptureHandle | undefined {
  const open = openMcpTurnOf(sessionId);
  if (!open) return undefined;
  const { turn } = open;
  const launch = ++turn.launches;
  return {
    record: (runtime, servers, startsIn, tools) => {
      if (!open.isOpen() || launch < turn.recorded) return;
      turn.recorded = launch;
      turn.runtime = runtime;
      turn.names = new Set(servers.map((server) => server.name));
      turn.endpoints = new Map();
      turn.tools = new Map(tools ?? []);
      for (const server of servers) {
        const endpoint = server.config
          ? mcpEndpointOf(server.config, startsIn, OWN_ENV_ONLY.has(runtime))
          : undefined;
        if (!endpoint) continue;
        turn.endpoints.set(server.name, endpoint.fingerprint);
        noteRecent({ server: server.name, origin: server.origin, endpoint });
      }
    },
  };
}

/** What a connected Doe host says about its MCP servers. */
interface DoeMcpHostFacts {
  /** Server name → the config it was connected with. */
  mcpServerConfigs: Readonly<Record<string, McpAppServerConnection>>;
  /** `managed:<server>:<tool>` → the tool's name as the model calls it. */
  mcpNames: ReadonlyMap<string, string>;
}

/**
 * Record a Doe turn's connected MCP servers into its open capture.
 *
 * @param capture - The turn's capture, from when the turn started; nothing is recorded without one.
 * @param host - The connected host.
 */
export function recordDoeMcpEndpoints(
  capture: McpCaptureHandle | undefined,
  host: DoeMcpHostFacts
): void {
  if (!capture) return;
  const servers: CapturedMcpServer[] = Object.entries(host.mcpServerConfigs).map(
    ([name, connection]) => ({
      name,
      origin: 'injected',
      config:
        connection.transport === 'stdio'
          ? {
              transport: 'stdio',
              command: connection.command,
              args: connection.args,
              env: connection.env,
            }
          : { transport: connection.transport, url: connection.url },
    })
  );
  const tools = new Map<string, string>();
  for (const [key, toolName] of host.mcpNames) {
    // A tool whose key two server names could start is left out: it names no server for sure.
    const fits = servers.filter((server) => key.startsWith(`managed:${server.name}:`));
    if (fits.length === 1) tools.set(toolName, fits[0]!.name);
  }
  // Doe starts a stdio server in this process's own folder.
  capture.record('doe', servers, process.cwd(), tools);
}

/** The endpoints seen in launches lately, oldest first. Never read by the trusted-source check. */
export function recentMcpEndpoints(): readonly RecentMcpEndpoint[] {
  return [...recent.values()];
}

/**
 * Forget every capture and recent endpoint.
 *
 * @internal Exported for testing.
 */
export function resetMcpEndpointCaptures(): void {
  clearMcpCaptureTurns();
  recent.clear();
}
