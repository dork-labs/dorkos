/** Host assembly supplies resources and tools; the standalone engine owns execution. */
import {
  DeferredToolRegistry,
  createLocalTools,
  createSkillTool,
  createToolSearch,
  createWebFetchTool,
  type ExecutionPolicy,
  type DoeEvent,
  type WebFetchOptions,
} from '@dorkos/doe';
import type {
  MessageOpts,
  ManagedMcpServerResolver,
  AgentRegistryPort,
} from '@dorkos/shared/agent-runtime';
import { homeOf, type AgentHome } from '@dorkos/shared/agent-facts';
import { runtimeFacts } from '../agent-facts.js';
import type { ConnectorRuntimeMcpInjection } from '../connector-tools.js';
import { managedConfigHeld } from '../shared/policy/managed-config.js';
import { turnProtectedRoots } from '../shared/policy/turn-protected-roots.js';
import { assembleDoeMcp } from './mcp.js';
import { assembleDoeResources } from './resources.js';
import { turnShownTools } from '../shared/policy/turn-tools-held.js';
import { buildDoeContextParts } from './context.js';
import { AGENT_PROMPT_TOOL_NAMES } from '../shared/tools/agent-tool-guidance.js';
import { DORKOS_MCP_SERVER_NAME } from '../../core/tool-names/tool-names.js';
import {
  chooseTrims,
  dorkosContextBudget,
  fitItemOf,
  joinFitted,
} from '../../session/context-window/context-fit.js';
import { fitHostTools, hostToolChars, type DoeWindow } from './window-fit.js';
import { loadsAgentToAgentTools } from '../shared/tools/tool-exposure-policy.js';
import { doeBuilderTool, type DoeBuilderLifecycle } from './builder.js';
/** Facade-owned turn binding and explicit child execution/network policies. */
export interface DoeHostOptions extends DoeBuilderLifecycle {
  sessionId: string;
  cwd: string;
  opts?: MessageOpts;
  plainTextRoomReply?: boolean;
  signal: AbortSignal;
  agentPath?: AgentHome;
  managedMcp?: ManagedMcpServerResolver;
  connectorInjection?: ConnectorRuntimeMcpInjection | null;
  mesh?: AgentRegistryPort;
  builderExecutionPolicy?: ExecutionPolicy;
  onEvent?: (event: DoeEvent) => void;
  webFetchPolicy?: WebFetchOptions;
  /**
   * The model's window. When set, DorkOS's own share is trimmed to fit it
   * (`session/context-window/context-fit.ts`); when absent, nothing is left out.
   */
  window?: DoeWindow;
  /** The effective, already-clamped mode for the folder pin. */
  full?: boolean;
}
/** Assemble a new turn with no retained routing or directory grants. Caller owns token revocation. */
export async function assembleDoeHost(options: DoeHostOptions) {
  options.signal.throwIfAborted();
  const resolution = runtimeFacts().home(options.cwd, options.opts?.forAgent);
  if (resolution.kind === 'refused') throw new Error('This turn cannot act as that agent.');
  const agentPath = options.agentPath ?? homeOf(resolution);
  const agentToAgent = loadsAgentToAgentTools(!!(agentPath && options.mesh?.getByPath(agentPath)));
  const held = await managedConfigHeld(
    agentPath,
    options.cwd,
    { full: options.full === true, sessionId: options.sessionId },
    options.mesh
  );
  const protectedRoots = turnProtectedRoots(options.cwd, agentPath, options.mesh);
  const mcp = await assembleDoeMcp({
    agentPath,
    connectorInjection: options.connectorInjection,
    servers:
      agentPath && !held ? options.managedMcp?.injectableServersForCwd(agentPath) : undefined,
    // Read fresh at each call, so a server removed mid-turn stops (DOR-3872).
    ...(agentPath && options.managedMcp
      ? {
          stillManaged: (name: string) =>
            name in (options.managedMcp!.injectableServersForCwd(agentPath) ?? {}),
        }
      : {}),
    signal: options.signal,
    agentToAgent,
  });
  try {
    const parts = await buildDoeContextParts({
      cwd: options.cwd,
      agentPath,
      opts: options.opts,
      plainTextRoomReply: options.plainTextRoomReply,
      hostConnected: mcp.hostConnected,
      shown: turnShownTools({ ids: [options.sessionId], runId: options.opts?.runId }),
      agentToAgent,
      offeredAgentTools: new Set(
        AGENT_PROMPT_TOOL_NAMES.filter((name) => mcp.names.has(`${DORKOS_MCP_SERVER_NAME}:${name}`))
      ),
    });
    // DorkOS's share is its text plus its always-loaded tool descriptions; on a
    // small window both are trimmed in one order (DOR-2839).
    const fit = chooseTrims(
      [
        ...parts.map(fitItemOf),
        {
          block: 'dorkos_tool_schemas' as const,
          chars: hostToolChars(mcp.tools, mcp.trustedHostToolNames),
        },
      ],
      options.window
        ? dorkosContextBudget(options.window.contextWindow, options.window.maxOutputTokens)
        : undefined
    );
    const context = joinFitted(parts, fit.dropped);
    const { resources, pathPolicy } = await assembleDoeResources({
      cwd: options.cwd,
      agentPath,
      additionalDirectories: options.opts?.additionalDirectories,
      context,
      protectedRoots,
    });
    const registry = new DeferredToolRegistry();
    for (const tool of createLocalTools({ workingDirectory: options.cwd, resources, pathPolicy }))
      registry.register(tool);
    registry.register(createSkillTool(resources));
    registry.register(createWebFetchTool(options.webFetchPolicy ?? { allowUrl: () => false }));
    registry.register(
      doeBuilderTool({
        cwd: options.cwd,
        resources,
        pathPolicy,
        executionPolicy: options.builderExecutionPolicy,
        onChildStart: options.onChildStart,
        onChildEnd: options.onChildEnd,
      })
    );
    const roomTurn = options.opts?.roomTurn !== undefined;
    for (const tool of fitHostTools(mcp.tools, mcp.trustedHostToolNames, fit.dropped, roomTurn))
      registry.register(tool);
    registry.register(createToolSearch(registry));
    options.signal.throwIfAborted();
    return {
      resources,
      registry,
      pathPolicy,
      protectedRoots,
      agentPath,
      roomToolsPosture: mcp.hostConnected,
      dispose: mcp.dispose,
      mcpNames: mcp.names,
      trustedHostToolNames: mcp.trustedHostToolNames,
      mcpStatus: mcp.statuses,
      mcpServerConfigs: mcp.serverConfigs,
    };
  } catch (error) {
    await mcp.dispose();
    throw error;
  }
}

/** Complete turn-owned host assembly handed to the runtime facade. */
export type DoeHostAssembly = Awaited<ReturnType<typeof assembleDoeHost>>;
