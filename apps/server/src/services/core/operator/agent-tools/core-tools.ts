/**
 * The four core tools' handlers and words (`ping`, `get_server_info`,
 * `get_session_count`, `get_agent`), as plain definitions the capabilities in
 * `./core-agent-capabilities.ts` run (spec `computer-side-starts-alone` §5.1,
 * C9b). They left Claude Code's folder: no Claude SDK `tool()` here, and what
 * they read in other domains comes through `AgentToolDeps.coreReach`.
 *
 * @module services/core/operator/agent-tools/core-tools
 */
import { z } from 'zod';
import { homeOf, readHomeManifest } from '@dorkos/shared/agent-facts';
import { env } from '../../../../env.js';
import { SERVER_VERSION } from '../../../../lib/version.js';
import { currentDistribution } from '../../../../lib/distribution/index.js';
import { withRegisteredNickname } from '../../../../lib/identity/registered-nickname.js';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';
import { jsonContent, structuredJsonContent } from '../../agent-tool-kit/agent-tool-kit.js';
import { coreReachOf } from './core-tool-reach.js';
import type { KitReads } from './kit-reads.js';

/**
 * Resolve the agent working directory from either an `agent_id` or `cwd` argument.
 * Exactly one must be provided (mutually exclusive). Throws descriptive errors
 * when validation fails.
 *
 * @param deps - MCP tool dependencies (needs `meshCore` when resolving by agent_id)
 * @param args - The agent_id or cwd provided by the caller
 * @returns The resolved absolute working directory path
 */
function resolveAgentCwd(deps: AgentToolDeps, args: { agent_id?: string; cwd?: string }): string {
  if (!args.agent_id && !args.cwd) {
    throw new Error('Either agent_id or cwd must be provided to identify the agent.');
  }
  if (args.agent_id && args.cwd) {
    throw new Error('Provide either agent_id or cwd, not both.');
  }
  if (args.cwd) {
    return args.cwd;
  }
  // agent_id path
  if (!deps.meshCore) {
    throw new Error('The agent directory is off, so agent_id cannot be resolved.');
  }
  const projectPath = deps.meshCore.getProjectPath(args.agent_id!);
  if (!projectPath) {
    throw new Error(`Agent not found: ${args.agent_id}`);
  }
  return projectPath;
}

/**
 * Ping handler — validates the MCP tool injection pipeline is working.
 * Returns a pong response with timestamp and server identifier.
 */
async function handlePing() {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({
          status: 'pong',
          timestamp: new Date().toISOString(),
          server: 'dorkos',
        }),
      },
    ],
  };
}

/**
 * Server info handler — returns DorkOS server metadata, including which kind of
 * DorkOS this is (`distribution`, see `lib/distribution/`), read on each call.
 */
async function handleGetServerInfo(args: { include_uptime?: boolean }) {
  const info: Record<string, unknown> = {
    product: 'DorkOS',
    port: env.DORKOS_PORT,
    version: SERVER_VERSION,
    distribution: currentDistribution(),
  };
  if (args.include_uptime) {
    info.uptime_seconds = Math.floor(process.uptime());
  }
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(info, null, 2),
      },
    ],
  };
}

/**
 * Session count handler factory — returns the number of sessions for a specific agent,
 * and how many of its chats still have background work running (DOR-2065).
 * Requires either `agent_id` (ULID) or `cwd` (working directory path) to scope the query.
 */
function createGetSessionCountHandler(deps: AgentToolDeps, countChats?: KitReads['countChats']) {
  const countUnavailable = 'Chat count is unavailable.';
  return async function handleGetSessionCount(args: { agent_id?: string; cwd?: string }) {
    let resolvedCwd: string | undefined;
    try {
      const reach = coreReachOf(deps);
      resolvedCwd = resolveAgentCwd(deps, args);
      const cwd = resolvedCwd;
      // The computer counts through the kit runner; the external server counts here.
      const { runtimes, backgroundWork } = countChats
        ? await countChats(cwd)
        : {
            runtimes: await deps.transcriptReader.listSessions(cwd),
            backgroundWork: await reach.countBackgroundWorkIn(cwd),
          };
      const warnings = runtimes
        .filter((row) => !row.complete)
        .map(({ runtime }) => ({ runtime, message: 'Some chats could not be counted.' }));
      const unavailable = runtimes.length === 0;
      return {
        ...(unavailable && { isError: true }),
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({
              count: runtimes.reduce((total, row) => total + row.count, 0),
              backgroundWork,
              cwd: resolvedCwd,
              ...(args.agent_id && { agent_id: args.agent_id }),
              complete: !unavailable && warnings.length === 0,
              runtimes,
              warnings,
              ...(unavailable && { error: countUnavailable }),
            }),
          },
        ],
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({
              error:
                resolvedCwd === undefined && err instanceof Error ? err.message : countUnavailable,
            }),
          },
        ],
        isError: true,
      };
    }
  };
}

/** Who is calling, as the registry verified it: what `get_agent` reads the file for. */
export type CoreToolCaller = Pick<CapabilityHandlerContext, 'identity' | 'agentIdentityPresented'>;

/**
 * Get the agent manifest for a specific agent.
 * Requires either `agent_id` (ULID) or `cwd` (working directory path).
 * Always available — not guarded by any feature flag. It reads like
 * `agent.current`: an agent reading another agent's home gets the file without
 * the fields that read leaves out; the person, and an agent reading its own
 * home, get all of it.
 */
function createGetAgentHandler(deps: AgentToolDeps, caller: CoreToolCaller) {
  return async (args: { agent_id?: string; cwd?: string }) => {
    try {
      const reach = coreReachOf(deps);
      // The folder resolved to the home it belongs to before anything is read:
      // a worktree or checkout of an agent's repo answers with the agent, and a
      // `.dork/` committed anywhere else answers nothing (spec `agent-home-desk`).
      const home = homeOf(reach.resolveAgentHome(resolveAgentCwd(deps, args)));
      const read = home ? await readHomeManifest(home) : null;
      if (!home || !read) {
        return structuredJsonContent({
          agent: null,
          message: 'No agent registered for the specified directory',
        });
      }
      const manifest = withRegisteredNickname(read, home, deps.meshCore);
      const agent = (await reach.anotherAgentAsks(caller, home))
        ? (reach.withoutPrivateToTheAgent(manifest) as typeof manifest)
        : manifest;
      return structuredJsonContent({ agent });
    } catch (err) {
      return jsonContent(
        { error: err instanceof Error ? err.message : 'Failed to read agent manifest' },
        true
      );
    }
  };
}

/** Zod schema for the agent_id / cwd parameter pair shared by scoped core tools. */
export const AGENT_SCOPE_INPUT = {
  agent_id: z.string().optional().describe('Agent ULID to scope the query to'),
  cwd: z.string().optional().describe('Working directory path to scope the query to'),
};

/** `get_server_info`'s input. */
export const SERVER_INFO_INPUT = {
  include_uptime: z.boolean().optional().describe('Include server uptime in seconds'),
};

/** `ping`'s description, which the model reads. */
export const PING_DESCRIPTION =
  'Check that the DorkOS server is running. Returns pong with a timestamp.';

/** `get_server_info`'s description, which the model reads. */
export const SERVER_INFO_DESCRIPTION =
  'Returns DorkOS server metadata: version, port, which kind of DorkOS this is (Mac app, Windows app, npm, Homebrew, Docker, dev checkout or unknown) with its architecture, and optionally uptime. Check the kind before giving update steps.';

/** `get_session_count`'s description, which the model reads. */
export const SESSION_COUNT_DESCRIPTION =
  'Counts chats across registered runtimes for an agent_id or cwd. Check complete, runtimes and warnings for missing chats. backgroundWork counts chats with observed running helpers, shells or Monitors.';

/** `get_agent`'s description, which the model reads. */
export const GET_AGENT_DESCRIPTION =
  'Get the agent manifest for a specific agent. Provide either agent_id (ULID) or cwd (working directory path). Returns the agent manifest from .dork/agent.json if one exists, or null if no agent is registered.';

/** What a core handler answers: JSON text, flagged on failure, sometimes structured too. */
type CoreToolResult = {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
};

/** One core tool as a plain definition: its name, words, raw input shape and handler. */
interface CoreToolDefinition {
  /** The MCP tool name, which the capability keeps and is gated by. */
  readonly name: string;
  /** The model-facing description. */
  readonly description: string;
  /** The raw input shape. */
  readonly inputSchema: z.ZodRawShape;
  /** The handler, answering with the MCP envelope. */
  readonly handler: (args: never) => Promise<CoreToolResult>;
}

/**
 * The core tool definitions: name, description, input schema, and handler,
 * the single source for both MCP servers.
 *
 * @param deps - Shared MCP tool dependencies.
 * @param caller - Who is calling; none is the person.
 * @param reads - The reads this call makes through the kit runner.
 */
export function getCoreTools(
  deps: AgentToolDeps,
  caller: CoreToolCaller = {},
  reads: KitReads = {}
): CoreToolDefinition[] {
  const define = <A>(
    name: string,
    description: string,
    inputSchema: z.ZodRawShape,
    handler: (args: A) => Promise<CoreToolResult>
  ): CoreToolDefinition => ({ name, description, inputSchema, handler: handler as never });
  return [
    define('ping', PING_DESCRIPTION, {}, handlePing),
    define('get_server_info', SERVER_INFO_DESCRIPTION, SERVER_INFO_INPUT, handleGetServerInfo),
    define(
      'get_session_count',
      SESSION_COUNT_DESCRIPTION,
      AGENT_SCOPE_INPUT,
      createGetSessionCountHandler(deps, reads.countChats)
    ),
    define(
      'get_agent',
      GET_AGENT_DESCRIPTION,
      AGENT_SCOPE_INPUT,
      createGetAgentHandler(deps, caller)
    ),
  ];
}
