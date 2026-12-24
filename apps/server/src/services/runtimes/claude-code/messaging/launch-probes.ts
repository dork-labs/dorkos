import { recordClaudeModelAliases } from '../sdk/first-model-response.js';
/**
 * The probes a launch fires at the subprocess it just started: what models it
 * offers, which MCP servers came up, which slash commands and subagents it
 * knows (spec `persistent-session-runtime` §P3, task 3.10).
 *
 * ## Why this is per PROCESS and not per turn
 *
 * Every one of these answers describes the SUBPROCESS, not the message that
 * happened to boot it, and none of them is awaited — the turn streams while they
 * settle in the background. On the resume-per-message path a process and a turn
 * were the same thing, so "fires on every query" and "fires on every turn" were
 * indistinguishable and the block lived inline in `executeSdkQuery`.
 *
 * A pump makes them different, and the difference is a bug waiting to happen: a
 * pump path that did not fire these would leave the model cache, the MCP status
 * snapshot, the command palette and the subagent list unpopulated for the whole
 * life of a warm session — a cockpit quietly missing four things, on the path
 * that is supposed to be indistinguishable from the other one. So the block
 * moved here and BOTH launchers call it.
 *
 * @module services/runtimes/claude-code/messaging/launch-probes
 */
import path from 'node:path';
import type { McpServerStatus, Options, Query } from '@anthropic-ai/claude-agent-sdk';
import type { McpAppServerConnection } from '@dorkos/shared/agent-runtime';
import { expandTilde } from '../../../../lib/boundary.js';
import { logger } from '../../../../lib/logger.js';
import { readSettingsFile } from '../repo-settings/repo-files.js';
import { SETTINGS_FILES, settingsFolders } from '../tool-gate/folder-settings-files.js';
import { LAUNCH_PROBE_ACK_TIMEOUT_MS, requestWithinBound } from '../sessions/bounded-control.js';
import {
  mcpCaptureFor,
  type CapturedMcpServer,
  type McpEndpointConfig,
} from '../../shared/mcp-endpoints/mcp-endpoint-capture.js';
import { toMcpAppConnection, type MessageSenderOpts } from './message-sender-shared.js';

/** A status's config, when it is one with an endpoint: a stdio command, or an http/sse address. */
function endpointConfigOf(config: McpServerStatus['config']): McpEndpointConfig | undefined {
  if (!config) return undefined;
  if ((config.type ?? 'stdio') === 'stdio' && 'command' in config) {
    // A folder only when the config names one; the SDK's type has none today.
    const cwd = (config as { cwd?: unknown }).cwd;
    return {
      transport: 'stdio',
      command: config.command,
      args: config.args,
      env: config.env,
      ...(typeof cwd === 'string' ? { cwd } : {}),
    };
  }
  if ((config.type === 'http' || config.type === 'sse') && 'url' in config) {
    return { transport: config.type, url: config.url };
  }
  // An in-process server, or one Claude reaches through its own proxy: no endpoint to bind.
  return undefined;
}

/** Where a server's definition came from, by the SDK's `source` (or its older `scope`). */
function originOf(status: McpServerStatus): CapturedMcpServer['origin'] {
  switch (status.source ?? status.scope) {
    case 'plugin':
      return 'plugin';
    case 'project':
      return 'project';
    // The servers DorkOS hands the launch.
    case 'dynamic':
      return 'injected';
    default:
      return 'other';
  }
}

/**
 * Every server a launch reported, each with its endpoint config when it has one, in the
 * runtime-neutral shape a turn's MCP endpoint capture records.
 *
 * @param statuses - The launch's `mcpServerStatus()` answer, DorkOS's own server included.
 * @param folderSetsEnv - The launch's folder settings set a variable, which every stdio server it
 *   starts inherits: no stdio config is reported, so none has an endpoint.
 * @internal Exported for testing.
 */
export function capturedMcpServersOf(
  statuses: readonly McpServerStatus[],
  folderSetsEnv = false
): CapturedMcpServer[] {
  return statuses.map((status) => {
    const found = endpointConfigOf(status.config);
    const config = found?.transport === 'stdio' && folderSetsEnv ? undefined : found;
    return { name: status.name, origin: originOf(status), ...(config ? { config } : {}) };
  });
}

/**
 * Whether any settings file a Claude Code launch in `cwd` may load sets any `env` variable. A file that
 * exists but can't be read, or folders that can't be read, count as ones that do.
 *
 * @param cwd - The folder the launch starts in.
 * @param userHome - The person's home folder as the launch sees it.
 * @internal Exported for testing.
 */
export function folderSettingsSetEnv(cwd: string, userHome: string): boolean {
  try {
    const { folders, localFolders } = settingsFolders(cwd, userHome);
    for (const folder of new Set([...folders, ...localFolders])) {
      for (const name of SETTINGS_FILES) {
        const read = readSettingsFile(path.join(folder, '.claude', name));
        if (read.kind === 'unverifiable') return true;
        if (read.kind !== 'parsed') continue;
        const env = (read.value as { env?: unknown } | null)?.env;
        // Any variable, not only PATH: each reaches every stdio server the launch starts.
        if (env && typeof env === 'object' && Object.keys(env).length > 0) return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

/** The slice of the SDK `Query` these probes use. */
type ProbeQuery = Pick<
  Query,
  'supportedModels' | 'mcpServerStatus' | 'supportedCommands' | 'supportedAgents'
>;

/**
 * Ask a freshly launched subprocess what it supports, and hand each answer to
 * the runtime cache. Never awaited and never throws: a probe that fails costs
 * the cache one refresh, never the turn.
 *
 * Not being awaited is not the same as being free (DOR-1301). A probe sent to a
 * subprocess that can no longer hear DorkOS is dropped in silence against a
 * promise nothing will settle, and since nobody is waiting, nobody notices: the
 * promise chain built here, and the callbacks it closes over, simply stay alive
 * for as long as the server does, once per probe per launch. (What the SDK
 * retains on its own side for the unanswered request is its business and is not
 * what this releases.) Each probe is bounded for that reason alone — the bound
 * cannot rescue an answer nobody is waiting for, it just lets the wait end.
 *
 * The MCP status answer is also recorded as the launching turn's MCP endpoints
 * (`mcp-endpoint-capture.ts`), when a turn is open on the chat as the launch fires: only that
 * turn's own answer counts, and a later turn on the same process records none. A launch whose
 * folder settings set any variable (or whose folder isn't known) records no stdio endpoint.
 *
 * @param agentQuery - The live query just returned by `query()`
 * @param opts - The runtime's cache callbacks
 * @param turn - The chat the launch runs, and the options it launched with: the folder it starts
 *   in and its environment's home folder (this computer's when it names none)
 */
export function fireLaunchProbes(
  agentQuery: ProbeQuery,
  opts: MessageSenderOpts,
  turn?: { sessionId: string; sdkOptions: Pick<Options, 'cwd' | 'env'> }
): void {
  // Non-blocking model fetch on first invocation
  if (opts.onModelsReceived) {
    requestWithinBound(
      () => agentQuery.supportedModels(),
      LAUNCH_PROBE_ACK_TIMEOUT_MS,
      'supportedModels'
    )
      // Whole objects, never a field pick — see the SdkReportedModel doc for
      // the capability-starvation incident a pick here caused.
      .then((models) => {
        recordClaudeModelAliases(agentQuery, models);
        opts.onModelsReceived!(models);
      })
      .catch((err) => {
        logger.debug('[launch-probes] failed to fetch supported models', { err });
      });
  }

  // Non-blocking MCP status snapshot — fires every query, overwrites cache
  const capture = turn ? mcpCaptureFor(turn.sessionId) : undefined;
  if (opts.onMcpStatusReceived || opts.onMcpServerConfigsReceived || capture) {
    requestWithinBound(
      () => agentQuery.mcpServerStatus(),
      LAUNCH_PROBE_ACK_TIMEOUT_MS,
      'mcpServerStatus'
    )
      .then((statuses) => {
        // Every server, DorkOS's own included, so a tool name that two servers spell alike fits
        // neither.
        if (capture) {
          const { cwd, env } = turn?.sdkOptions ?? {};
          const setsPath = !cwd || folderSettingsSetEnv(cwd, env?.HOME ?? expandTilde('~'));
          capture.record('claude-code', capturedMcpServersOf(statuses, setsPath), cwd);
        }
        const external = statuses.filter((s) => s.name !== 'dorkos');
        opts.onMcpStatusReceived?.(
          external.map((s) => ({
            name: s.name,
            type:
              s.config?.type === 'sse' || s.config?.type === 'http'
                ? s.config.type
                : ('stdio' as const),
            status: s.status,
            error: s.error,
            scope: s.scope,
          }))
        );
        // Capture resolved connection config server-side for MCP App resource
        // reads (ADR 260708-141143). Kept separate from the client-facing entry.
        if (opts.onMcpServerConfigsReceived) {
          const captured: Array<{ name: string; connection: McpAppServerConnection }> = [];
          for (const s of external) {
            const connection = toMcpAppConnection(s.config);
            if (connection) captured.push({ name: s.name, connection });
          }
          opts.onMcpServerConfigsReceived(captured);
        }
      })
      .catch((err) => {
        logger.debug('[launch-probes] failed to fetch MCP server status', { err });
      });
  }

  // Non-blocking command discovery — fires on first query, caches on runtime
  if (opts.onCommandsReceived) {
    requestWithinBound(
      () => agentQuery.supportedCommands(),
      LAUNCH_PROBE_ACK_TIMEOUT_MS,
      'supportedCommands'
    )
      .then((commands) => {
        opts.onCommandsReceived!(
          commands.map((c) => ({
            name: c.name,
            description: c.description,
            argumentHint: c.argumentHint,
            aliases: c.aliases,
          }))
        );
      })
      .catch((err) => {
        logger.debug('[launch-probes] failed to fetch supported commands', { err });
      });
  }

  // Non-blocking subagent discovery — fires on first query, caches on runtime
  if (opts.onSubagentsReceived && agentQuery.supportedAgents) {
    const supportedAgents = agentQuery.supportedAgents.bind(agentQuery);
    requestWithinBound(() => supportedAgents(), LAUNCH_PROBE_ACK_TIMEOUT_MS, 'supportedAgents')
      .then((agents) => {
        opts.onSubagentsReceived!(
          agents.map((a) => ({
            name: a.name,
            description: a.description,
            model: a.model,
          }))
        );
      })
      .catch((err) => {
        logger.debug('[launch-probes] failed to fetch supported agents', { err });
      });
  }
}
