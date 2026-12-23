/**
 * MCP servers a person adds once for every agent (DOR-3213): the wire shapes of
 * Connections → MCP servers.
 *
 * A global server is the same connection an agent's own managed server is
 * (`McpServerTransportSchema`), plus two things an agent's never needs: the
 * agents it is kept from (`excludedAgents`), and which of its env and header
 * names hold secrets. Secret values go in once, typed by a person, and never
 * come back out: the view carries the name and `secret: true`, with no value.
 *
 * @module shared/global-mcp-schemas
 */
import { z } from 'zod';
import { McpServerTransportSchema } from './mesh-schemas.js';

/**
 * Names that hold a secret unless a person says otherwise: any env or header
 * name containing one of these words, `Authorization` included.
 */
export const SECRET_NAME_PATTERN =
  /TOKEN|KEY|SECRET|PASS|PWD|BEARER|AUTH|COOKIE|CREDENTIAL|DATABASE_URL|DSN/i;

/**
 * Whether an env or header name holds a secret: it matches
 * {@link SECRET_NAME_PATTERN}, or a person marked it.
 *
 * @param name - The env or header name.
 * @param marked - Names a person marked secret.
 */
export function isSecretName(name: string, marked: readonly string[] = []): boolean {
  return SECRET_NAME_PATTERN.test(name) || marked.includes(name);
}

/** Programs that fetch and run the package named in their arguments. */
const PACKAGE_RUNNERS = new Set(['npx', 'bunx', 'uvx']);

/** Flags that change nothing about which package a runner runs. */
const QUIET_RUNNER_FLAGS = new Set(['-y', '--yes', '-q', '--quiet']);

/** A package spec with an exact version: `name@1.2.3`, `@scope/name@1.2.3`, `name==1.2.3`. */
const PINNED_SPEC = /(?:.@|==)\d[^/\s]*$/;

/** The longest spec {@link isUnpinnedPackage} reads for a version; a longer one counts as unpinned. */
const MAX_PINNED_SPEC_LENGTH = 512;

/**
 * The package a runner will run, or `undefined`. Any flag beyond the quiet ones
 * can change what really runs (`npx --package=other name`), so then it names
 * nothing rather than something that might not be true.
 *
 * @param command - The program.
 * @param args - Its arguments.
 */
export function runnerPackageSpec(command: string, args: readonly string[]): string | undefined {
  if (!PACKAGE_RUNNERS.has(command)) return undefined;
  const spec = args.find((arg) => !QUIET_RUNNER_FLAGS.has(arg));
  return spec === undefined || spec.startsWith('-') ? undefined : spec;
}

/**
 * Whether a command runs a package whose version could change later. A runner whose
 * arguments carry any other flag counts: `npx --package=other name` may not run `name`.
 * So does a spec over 512 characters.
 *
 * @param command - The program.
 * @param args - Its arguments.
 */
export function isUnpinnedPackage(command: string, args: readonly string[]): boolean {
  if (!PACKAGE_RUNNERS.has(command)) return false;
  const spec = runnerPackageSpec(command, args);
  // Past the cap a spec counts as unpinned, the side that only adds a warning,
  // and the pattern never reads it: on a long spec it rescans once per `@`.
  if (spec === undefined || spec.length > MAX_PINNED_SPEC_LENGTH) return true;
  return !PINNED_SPEC.test(spec);
}

/** The name of DorkOS's own tool server, on every runtime. */
export const DORKOS_TOOL_SERVER_NAME = 'dorkos';

/** The name of the server DorkOS's connected-app tools ride, on every runtime. */
export const DORKOS_CONNECTIONS_SERVER_NAME = 'dorkos_connections';

/**
 * The MCP server names DorkOS's own servers use (DOR-3600). No server a person
 * or an agent adds may take one, whatever its case, so nothing can stand in for
 * DorkOS's tools on any runtime.
 */
export const RESERVED_MCP_SERVER_NAMES: readonly string[] = [
  DORKOS_TOOL_SERVER_NAME,
  DORKOS_CONNECTIONS_SERVER_NAME,
];

/**
 * Whether `name` is one of {@link RESERVED_MCP_SERVER_NAMES}, compared without case.
 *
 * @param name - A server name.
 */
export function isReservedMcpServerName(name: string): boolean {
  return RESERVED_MCP_SERVER_NAMES.includes(name.toLowerCase());
}

/**
 * Leave out every server whose name is one of DorkOS's own, whatever its case:
 * the one rule every runtime and the managed-server service apply (DOR-3600).
 *
 * @param servers - Servers by name.
 * @returns The servers that may run, and the names left out (for a warning).
 */
export function partitionReservedMcpServers<T>(servers: Record<string, T>): {
  kept: Record<string, T>;
  reserved: string[];
} {
  const kept: Record<string, T> = {};
  const reserved: string[] = [];
  for (const [name, server] of Object.entries(servers)) {
    if (isReservedMcpServerName(name)) reserved.push(name);
    else kept[name] = server;
  }
  return { kept, reserved };
}

/**
 * What a person is told when a name is one of DorkOS's own: by the Name field,
 * and by the server's refusal.
 *
 * @param name - The name as typed.
 */
export function reservedMcpServerNameMessage(name: string): string {
  return `${name} is one of DorkOS's own names. Pick another.`;
}

/** A global server's name: the same rule an agent's managed server follows. */
export const GlobalMcpServerNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9_-]+$/, 'Use letters, numbers, dashes and underscores');

/**
 * The addresses a global server may have. The `//` is not optional: `http:user:pw@host` parses as
 * a URL, with its password in a shape the mask would have to guess at. Nor is a space, which ends
 * the address as the mask reads it and would leave the rest of a password showing.
 */
export const GLOBAL_MCP_URL_PATTERN = /^https?:\/\/\S+$/i;

/**
 * Split an arguments line the way a shell would for plain words and quotes: `-y "a b"` is two
 * arguments. A quote with no end stays part of its word.
 *
 * @param text - What the person typed.
 */
export function splitArgs(text: string): string[] {
  const args: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S)/g;
  let current: string | null = null;
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    // A gap since the last piece ends the argument.
    if (current !== null && match.index > end) {
      args.push(current);
      current = null;
    }
    current = (current ?? '') + (match[1] ?? match[2] ?? match[3] ?? '');
    end = match.index + match[0].length;
  }
  if (current !== null) args.push(current);
  return args;
}

/** The longest argument the secret check reads, so a big paste can't hold up the server. */
export const MAX_GLOBAL_MCP_ARG_LENGTH = 4096;

/** The most arguments a global server can have. */
export const MAX_GLOBAL_MCP_ARGS = 100;

/** The most characters a global server's arguments can hold in all. */
export const MAX_GLOBAL_MCP_ARGS_TOTAL = 16_384;

/**
 * Whether arguments are short enough to read on every list and every check.
 *
 * @param args - The arguments.
 */
export function globalMcpArgsFit(args: readonly string[]): boolean {
  return (
    args.length <= MAX_GLOBAL_MCP_ARGS &&
    args.every((arg) => arg.length <= MAX_GLOBAL_MCP_ARG_LENGTH) &&
    args.reduce((total, arg) => total + arg.length, 0) <= MAX_GLOBAL_MCP_ARGS_TOTAL
  );
}

/** What a person sends to add a global server, or to replace one. */
export const GlobalMcpServerInputSchema = z.object({
  name: GlobalMcpServerNameSchema,
  connection: McpServerTransportSchema.refine(
    (connection) =>
      connection.transport === 'stdio'
        ? globalMcpArgsFit(connection.args)
        : GLOBAL_MCP_URL_PATTERN.test(connection.url),
    { message: 'Use an address starting https:// or http://, and arguments that fit.' }
  ),
  /** Extra env or header names to keep secret, beyond {@link SECRET_NAME_PATTERN}. */
  secretNames: z.array(z.string().min(1)).max(64).default([]),
  /** Agent ids this server is kept from. Empty means every agent. */
  excludedAgents: z.array(z.string().min(1)).max(500).default([]),
  /** Off until a person turns it on, like an agent's own server. */
  enabled: z.boolean().default(false),
});

export type GlobalMcpServerInput = z.infer<typeof GlobalMcpServerInputSchema>;

/** The two switches a person can flip without re-entering the server. */
export const GlobalMcpServerPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    excludedAgents: z.array(z.string().min(1)).max(500).optional(),
  })
  // Strict: a switch never changes what runs, so anything else is refused, not ignored.
  .strict()
  .refine((patch) => patch.enabled !== undefined || patch.excludedAgents !== undefined, {
    message: 'Nothing to change',
  });

export type GlobalMcpServerPatch = z.infer<typeof GlobalMcpServerPatchSchema>;

/**
 * One env var or header as a person sees it: its name, never its value. Reads
 * need no session at an open gate, so what a value holds stays out whatever its
 * name, and a later Edit starts from an empty field.
 */
export const GlobalMcpServerFieldSchema = z.object({
  name: z.string(),
  secret: z.boolean(),
});

export type GlobalMcpServerField = z.infer<typeof GlobalMcpServerFieldSchema>;

/**
 * Something on a server a person should look at: an env name that changes
 * what the program loads, or why a saved server is not started.
 */
export const GlobalMcpServerWarningSchema = z.object({
  /** The env name, or the server's name when the whole server is stopped. */
  name: z.string(),
  note: z.string(),
});

export type GlobalMcpServerWarning = z.infer<typeof GlobalMcpServerWarningSchema>;

/** One global server as Connections → MCP servers lists it. */
export const GlobalMcpServerViewSchema = z.object({
  name: z.string(),
  enabled: z.boolean(),
  transport: z.enum(['stdio', 'http', 'sse']),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().optional(),
  env: z.array(GlobalMcpServerFieldSchema),
  headers: z.array(GlobalMcpServerFieldSchema),
  excludedAgents: z.array(z.string()),
  addedAt: z.string(),
  /**
   * Runtimes that skip this server. Codex and OpenCode cannot connect an
   * SSE-only server, so their agents go without it.
   */
  skippedOn: z.array(z.enum(['codex', 'opencode'])),
  /** What to look at twice, and why a saved server is not started. */
  warnings: z.array(GlobalMcpServerWarningSchema),
  /**
   * Its name is one of DorkOS's own (DOR-3600), so no agent gets its tools.
   * Decided by the server from the saved name (DOR-4262); a server saved before
   * the rule keeps running for the person's checks, never for an agent.
   */
  reservedName: z.boolean(),
});

export type GlobalMcpServerView = z.infer<typeof GlobalMcpServerViewSchema>;

/** `POST /api/mcp-servers/check-args`: the arguments as a person typed them. */
export const GlobalMcpArgsCheckSchema = z.object({
  args: z.array(z.string()).refine(globalMcpArgsFit),
});

/** What the check answers. It warns and never refuses. */
export const GlobalMcpArgsCheckResultSchema = z.object({
  looksSecret: z.boolean(),
});

export type GlobalMcpArgsCheckResult = z.infer<typeof GlobalMcpArgsCheckResultSchema>;

/** `GET /api/mcp-servers`. */
export const GlobalMcpServerListSchema = z.object({
  servers: z.array(GlobalMcpServerViewSchema),
});

export type GlobalMcpServerList = z.infer<typeof GlobalMcpServerListSchema>;

/**
 * One tool a global server listed when its sheet opened (DOR-4118). Its name and description come
 * from the server: untrusted text, shown as plain text and never put in an agent's context.
 */
export const GlobalMcpCheckedToolSchema = z.object({
  name: z.string(),
  description: z.string(),
  /** The server added it since an earlier check, within the last day. */
  isNew: z.boolean(),
});

export type GlobalMcpCheckedTool = z.infer<typeof GlobalMcpCheckedToolSchema>;

/**
 * `POST /api/mcp-servers/:name/tools`. A server that is off, or not approved, is never started and
 * answers `not-checked`.
 */
export const GlobalMcpToolsCheckSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('not-checked') }),
  z.object({
    status: z.literal('ok'),
    tools: z.array(GlobalMcpCheckedToolSchema),
    /** Tools the server added since its last check. */
    added: z.array(z.string()),
    /** Tools listed past the caps, which were not kept. */
    omitted: z.number().int().nonnegative(),
  }),
  z.object({ status: z.literal('needs-sign-in') }),
  z.object({ status: z.literal('unreachable'), error: z.string() }),
  /**
   * It answered, but its name is one of DorkOS's own, so no agent gets these
   * tools (DOR-4262). Never `ok`: the sheet says why and still lists them.
   */
  z.object({
    status: z.literal('reserved-name'),
    tools: z.array(GlobalMcpCheckedToolSchema),
    added: z.array(z.string()),
    omitted: z.number().int().nonnegative(),
  }),
]);

export type GlobalMcpToolsCheck = z.infer<typeof GlobalMcpToolsCheckSchema>;

/** One agent's standing yes for a global server: it uses it, or one tool on it, without asking. */
export const GlobalMcpStandingAllowSchema = z.object({
  agentId: z.string(),
  agentName: z.string(),
  /** The exact rule, `mcp__{server}`, `mcp__{server}__*` or `mcp__{server}__{tool}`. */
  rule: z.string(),
  /** Every tool on the server, new ones included, or the one tool. */
  breadth: z.enum(['server', 'tool']),
  tool: z.string().optional(),
  /** Which settings file holds it. Undo reaches only `settings.local.json`. */
  file: z.enum(['settings.json', 'settings.local.json']),
});

export type GlobalMcpStandingAllow = z.infer<typeof GlobalMcpStandingAllowSchema>;

/** `GET /api/mcp-servers/:name/allows`. */
export const GlobalMcpStandingAllowListSchema = z.object({
  allows: z.array(GlobalMcpStandingAllowSchema),
});

export type GlobalMcpStandingAllowList = z.infer<typeof GlobalMcpStandingAllowListSchema>;
