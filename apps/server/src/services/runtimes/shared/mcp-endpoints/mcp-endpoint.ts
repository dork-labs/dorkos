/**
 * An MCP server's endpoint, as a trusted `mcp-server` entry is bound to it (spec `fewer-asks`
 * §7.2): a SHA-256 fingerprint over the exact address or command a server runs as, and the same
 * endpoint in words for the add card.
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
 * A different address, command, argument, folder or variable is a different endpoint. Only the hex
 * leaves this module's fingerprint: an environment variable's value is never kept, logged or
 * shown. The words name each variable, never its value.
 *
 * @module services/runtimes/shared/mcp-endpoints/mcp-endpoint
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { McpTrustCandidate } from '@dorkos/shared/permissions';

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
 */
function resolvedCommand(
  command: string,
  cwd: string,
  env: Readonly<Record<string, string>> | undefined
): string | undefined {
  if (command === '' || command.includes('\0')) return undefined;
  if (path.isAbsolute(command)) return runnable(command) ? path.normalize(command) : undefined;
  if (command.includes('/') || command.includes(path.sep)) {
    const file = path.resolve(cwd, command);
    return runnable(file) ? file : undefined;
  }
  // The server's own PATH when it sets one: a launch looks a bare name up there. Otherwise the
  // PATH this process hands a launch it starts; `env.ts` holds no PATH.
  // eslint-disable-next-line no-restricted-syntax -- the ambient lookup path a spawn searches
  const search = env?.PATH ?? process.env.PATH ?? '';
  for (const dir of search.split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const file = path.join(dir, command);
    if (runnable(file)) return file;
  }
  return undefined;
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
 * that isn't `http(s)`, a command that doesn't resolve, a stdio server whose folder isn't known.
 *
 * @param config - The server's config, as a runtime reported it or a store holds it.
 * @param startsIn - The folder a stdio server starts in when its config names none.
 */
export function mcpEndpointOf(
  config: McpEndpointConfig,
  startsIn?: string | undefined
): McpEndpoint | undefined {
  try {
    if (config.transport !== 'stdio') {
      const url = plainUrl(config.url);
      if (!url) return undefined;
      return {
        fingerprint: sha256({ type: config.transport, url }),
        words: { transport: config.transport, url },
        unpinned: false,
      };
    }
    const cwd = config.cwd ?? startsIn;
    if (!cwd || !path.isAbsolute(cwd)) return undefined;
    const folder = path.resolve(cwd);
    const command = resolvedCommand(config.command, folder, config.env);
    if (!command) return undefined;
    const args = [...(config.args ?? [])];
    const env = Object.entries(config.env ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return {
      fingerprint: sha256({ type: 'stdio', command, args, cwd: folder, env }),
      words: {
        transport: 'stdio',
        command,
        args,
        cwd: folder,
        envNames: env.map(([name]) => name),
      },
      unpinned: launchesUnpinned(command, args),
    };
  } catch {
    return undefined;
  }
}
