/**
 * The MCP servers a person can trust (spec `fewer-asks` §7.2), each bound to an endpoint the
 * server computed from a config it can see itself:
 *
 * - the servers for every agent (the global MCP store), at their address;
 * - each agent's own servers and the ones for every agent, as DorkOS hands them to that agent,
 *   started in the agent's folder;
 * - the servers recent launches reported (`mcp-endpoint-capture.ts`), as each ran.
 *
 * Each candidate has an id the add names (`../trusted-source-writes.ts`), and the add looks the id up
 * here again, so the endpoint stored is always one this server computed, never one a caller typed.
 * The read shows the endpoint in words: an address with no sign-in part and its query's parameters
 * by name only, or a command, its arguments, its folder and its variables' names. A variable's
 * value and a query parameter's value never leave the server.
 *
 * Only a person reads them, at this computer, as the trusted sources themselves.
 *
 * @module services/core/permissions/mcp-trust/trusted-mcp-candidates
 */
import { createHash } from 'node:crypto';
import {
  McpTrustCandidateListResponseSchema,
  quoteMcpArg,
  TrustedMcpServerNameSchema,
  type McpTrustCandidate,
} from '@dorkos/shared/permissions';
import type { McpAppServerConnection } from '@dorkos/shared/agent-runtime';
import { PageQuerySchema } from '@dorkos/shared/paging';
import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
} from '../../capabilities/capability-definition.js';
import { encodePageCursor, openPageCursor } from '../../../../lib/paging/keyset-page.js';
import type {
  McpEndpoint,
  McpEndpointConfig,
  RecentMcpEndpoint,
} from '../../../runtimes/shared/mcp-endpoints/mcp-endpoint-capture.js';

/** Where the candidates are read from, and how an endpoint is told. Set once at boot. */
export interface McpCandidateSources {
  /** An endpoint from a config (`mcpEndpointOf`), or `undefined` when it has none. */
  endpointOf: (config: McpEndpointConfig, startsIn?: string) => McpEndpoint | undefined;
  /** The endpoints recent launches reported (`recentMcpEndpoints`). */
  recent: () => readonly RecentMcpEndpoint[];
  /** The enabled servers for every agent, with their resolved connections. */
  globalServers: () => ReadonlyArray<{ name: string; connection: McpAppServerConnection }>;
  /** Each agent's folder, and the servers DorkOS hands a turn there. */
  agentServers: () => ReadonlyArray<{
    cwd: string;
    servers: Readonly<Record<string, McpAppServerConnection>>;
  }>;
}

let sources: McpCandidateSources | undefined;

/**
 * Set where candidates are read from, or `undefined` to list none.
 *
 * @param next - The sources.
 */
export function setMcpCandidateSources(next: McpCandidateSources | undefined): void {
  sources = next;
}

/** A candidate with the fingerprint an add stores. The fingerprint never leaves the server. */
export interface ResolvedMcpCandidate extends McpTrustCandidate {
  fingerprint: string;
}

/** A store's connection as an endpoint config. */
function configOf(connection: McpAppServerConnection): McpEndpointConfig {
  return connection.transport === 'stdio'
    ? {
        transport: 'stdio',
        command: connection.command,
        args: connection.args,
        env: connection.env,
      }
    : { transport: connection.transport, url: connection.url };
}

/** A candidate's id: the same server at the same endpoint has the same id. */
function candidateId(server: string, fingerprint: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify(['mcp-trust-candidate', server, fingerprint]))
    .digest('hex');
  return `mcpc_${digest.slice(0, 24)}`;
}

/** Read one source, leaving it out when it can't be read. */
function each<T>(read: (() => readonly T[]) | undefined): readonly T[] {
  try {
    return read?.() ?? [];
  } catch {
    return [];
  }
}

/**
 * Every MCP server a person can trust, by server name, then id. A server whose name an entry
 * can't hold, or whose endpoint can't be told apart, is left out.
 *
 * @internal Exported for testing.
 */
export function listMcpTrustCandidates(): ResolvedMcpCandidate[] {
  const found = new Map<string, ResolvedMcpCandidate>();
  if (!sources) return [];
  const { endpointOf } = sources;
  const add = (server: string, origin: McpTrustCandidate['origin'], endpoint: McpEndpoint) => {
    if (!TrustedMcpServerNameSchema.safeParse(server).success) return;
    const id = candidateId(server, endpoint.fingerprint);
    if (found.has(id)) return;
    found.set(id, {
      id,
      server,
      origin,
      endpoint: endpoint.words,
      unpinned: endpoint.unpinned,
      fingerprint: endpoint.fingerprint,
    });
  };
  const globals = each(sources.globalServers);
  // A server for every agent at its address. A command's folder is the agent's: see below.
  for (const { name, connection } of globals) {
    if (connection.transport === 'stdio') continue;
    const endpoint = endpointOf(configOf(connection));
    if (endpoint) add(name, 'global', endpoint);
  }
  const globalByName = new Map(globals.map((server) => [server.name, server.connection]));
  for (const agent of each(sources.agentServers)) {
    for (const [name, connection] of Object.entries(agent.servers)) {
      const endpoint = endpointOf(configOf(connection), agent.cwd);
      if (!endpoint) continue;
      // The global server, unless the agent's own server of that name replaced it.
      const global = globalByName.get(name);
      const fromGlobal =
        global !== undefined &&
        endpointOf(configOf(global), agent.cwd)?.fingerprint === endpoint.fingerprint;
      add(name, fromGlobal ? 'global' : 'injected', endpoint);
    }
  }
  for (const seen of each(sources.recent)) add(seen.server, seen.origin, seen.endpoint);
  return [...found.values()].sort(
    (a, b) => a.server.localeCompare(b.server) || a.id.localeCompare(b.id)
  );
}

/** The longest short line a trusted entry keeps. */
const ENDPOINT_LINE_MAX = 200;

/** A path's last part: a command or folder by its own name, never where it sits. */
function lastPart(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * An endpoint's words as one short line, for the trusted list's row: the address as the card
 * shows it (`https://host/path?token=…`), or the command by its own name with its arguments, each
 * quoted where it holds a space, and the folder it starts in. Built only from the words, so every
 * value they hide stays hidden; cut to {@link ENDPOINT_LINE_MAX} characters.
 *
 * @param words - A candidate's endpoint in words.
 */
export function mcpEndpointLine(words: McpTrustCandidate['endpoint']): string {
  const line =
    words.transport === 'stdio'
      ? [lastPart(words.command), ...words.args.map(quoteMcpArg)].join(' ') +
        (words.cwd ? ` (in ${lastPart(words.cwd)})` : '')
      : words.url;
  const clean = line.replace(/[\p{Cc}\p{Cf}]/gu, '');
  return clean.length > ENDPOINT_LINE_MAX ? `${clean.slice(0, ENDPOINT_LINE_MAX - 1)}…` : clean;
}

/**
 * The candidate an add names, looked up again now, or `undefined` when it is gone.
 *
 * @param id - The candidate's id.
 */
export function mcpTrustCandidateById(id: string): ResolvedMcpCandidate | undefined {
  return listMcpTrustCandidates().find((candidate) => candidate.id === id);
}

/** The list the candidates' cursors are bound to. */
const CANDIDATE_LIST = 'permission-mcp-trust-candidates';

/** The tool code a read from the network is refused with. */
const NOT_FROM_NETWORK_CODE = 'PERMISSIONS_MCP_CANDIDATES_NOT_FROM_NETWORK';

/** What that refusal says, on every surface. */
const NOT_FROM_NETWORK = 'MCP servers to trust show only at this computer.';

/** `permissions.view_mcp_trust_candidates`: the MCP servers a person can trust. */
export const viewMcpTrustCandidatesCapability = defineCapability({
  id: 'permissions.view_mcp_trust_candidates',
  title: 'Read the MCP servers that can be trusted',
  description:
    'Every MCP server this computer can bind a trusted source to, by server name: where its ' +
    'config came from, its endpoint in words (an address with its query parameters by name, or ' +
    'a command with its arguments, folder and variable names, never their values), and whether ' +
    'its code can change under the same endpoint. An add names one by its id. It comes a page ' +
    'at a time (limit, at most 200): pass nextCursor back as cursor; nextCursor is null on the ' +
    'last one. Only a person, at this computer: an agent or a program holding a key is refused.',
  tier: 'observe',
  area: null,
  areaNote: 'a person’s own list, read on the Permissions page; no agent reads it',
  input: PageQuerySchema,
  output: McpTrustCandidateListResponseSchema,
  httpErrors: {
    403: {
      description:
        '`person_only`: an agent or a program holding a key. `not_from_network`: asked from ' +
        'your network; the list is read only at this computer.',
      says: { [NOT_FROM_NETWORK_CODE]: { code: 'not_from_network', detail: NOT_FROM_NETWORK } },
    },
  },
  surfaces: {
    http: {
      method: 'get',
      path: '/api/permissions/trusted-sources/mcp-candidates',
      audience: 'person',
    },
  },
  invoke: async (_deps, { cursor, limit }, context) => {
    // As the trusted sources' own read: only at this computer, and never with no HTTP door.
    if (!context.request || context.request.fromNetwork) {
      throw new CapabilityToolError({ code: NOT_FROM_NETWORK_CODE, error: NOT_FROM_NETWORK });
    }
    const after = cursor && openPageCursor(CANDIDATE_LIST, cursor, invalidCursor);
    const all = listMcpTrustCandidates();
    const rest = after
      ? all.filter((candidate) => {
          const byName = candidate.server.localeCompare(after[0]);
          return byName > 0 || (byName === 0 && candidate.id.localeCompare(after[1]) > 0);
        })
      : all;
    const page = rest.slice(0, limit);
    const last = page.at(-1);
    return {
      // The fingerprint stays here: an add names the id, and the server looks it up again.
      candidates: page.map(({ fingerprint: _kept, ...candidate }) => candidate),
      nextCursor:
        rest.length > limit && last
          ? encodePageCursor(CANDIDATE_LIST, [last.server, last.id])
          : null,
    };
  },
});
