/**
 * Which endpoint each MCP server a turn can call runs as, captured from that turn's own launch
 * (spec `fewer-asks` §7.2), so a read of a trusted `mcp-server` entry is matched by its endpoint and
 * never by its name alone.
 *
 * ## Keyed by chat and turn, cleared at turn end
 *
 * A turn opens its capture when its stream starts (`record/audit/outside-text-stream.ts`) and
 * closes it when the
 * stream ends. A runtime asks for the open capture when it launches the turn
 * ({@link mcpCaptureFor}) and records into it what its launch reported. An answer that lands after
 * its turn closed, or under a turn that is no longer the chat's open one, records nothing. Nothing
 * is keyed by folder, and nothing survives a restart.
 *
 * Only Claude Code and Doe record a capture. Any other runtime's MCP read finds none, so it is
 * never trusted.
 *
 * ## Recent endpoints
 *
 * Every captured endpoint is also kept, bounded, as one a person may pick on the add card
 * (`core/permissions/mcp-trust/trusted-mcp-candidates.ts`). That list is never read by the trusted-source
 * check.
 *
 * @module services/runtimes/shared/mcp-endpoints/mcp-endpoint-capture
 */
import type { McpTrustCandidate } from '@dorkos/shared/permissions';
import { primaryOf } from '../../../session/resolution/session-key-registry.js';
import { mcpEndpointOf, type McpEndpoint, type McpEndpointConfig } from './mcp-endpoint.js';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';

/** The runtimes whose launches report their MCP servers' configs. */
type CapturingRuntime = 'claude-code' | 'doe';

/** One server a launch reported. */
export interface CapturedMcpServer {
  /** Its configured name. */
  name: string;
  /** Its config, when the launch reported one. A server with none has no endpoint. */
  config?: McpEndpointConfig | undefined;
  /** Where its config came from. */
  origin: McpTrustCandidate['origin'];
}

/** What one turn's launch reported. */
interface TurnCapture {
  /** The runtime that recorded it; `undefined` until a launch answers. */
  runtime?: CapturingRuntime;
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

/** An endpoint seen in a launch lately, for the add card. */
export interface RecentMcpEndpoint {
  server: string;
  origin: McpTrustCandidate['origin'];
  endpoint: McpEndpoint;
}

/** The most recent endpoints kept. */
const MAX_RECENT = 100;

/** `[server, fingerprint]` → the endpoint, oldest first. */
const recent = new Map<string, RecentMcpEndpoint>();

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
    runtime: CapturingRuntime,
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
  const key = primaryOf(sessionId);
  const turn = turns.get(key);
  if (!turn) return undefined;
  const launch = ++turn.launches;
  return {
    record: (runtime, servers, startsIn, tools) => {
      if (turns.get(key) !== turn || launch < turn.recorded) return;
      turn.recorded = launch;
      turn.runtime = runtime;
      turn.names = new Set(servers.map((server) => server.name));
      turn.endpoints = new Map();
      turn.tools = new Map(tools ?? []);
      for (const server of servers) {
        const endpoint = server.config ? mcpEndpointOf(server.config, startsIn) : undefined;
        if (!endpoint) continue;
        turn.endpoints.set(server.name, endpoint.fingerprint);
        noteRecent({ server: server.name, origin: server.origin, endpoint });
      }
    },
  };
}

/** How Claude Code spells a server's name inside a tool's name. */
function claudeToolNameOf(server: string): string {
  return server.replace(/[^a-zA-Z0-9_-]/g, '_');
}

/** The one server a read names in this turn, or `undefined` when none, or more than one, fits. */
function serverOf(turn: TurnCapture, source: Extract<ReadMarkSource, { kind: 'mcp' }>) {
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
    const server = serverOf(turn, bare);
    if (!server) return bare;
    const endpoint = turn.endpoints.get(server);
    return { ...bare, server, ...(endpoint ? { endpoint } : {}) };
  } catch {
    // A read that can't be looked up names no server, so nothing can trust it.
    return { kind: 'mcp' };
  }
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
  turns.clear();
  recent.clear();
}
