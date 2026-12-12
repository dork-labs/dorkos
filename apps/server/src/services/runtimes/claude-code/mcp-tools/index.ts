/**
 * Claude Code's in-session `dorkos` MCP server: the glue between the Agent SDK
 * and DorkOS's tools (spec `computer-side-starts-alone` §5.1, C11).
 *
 * It holds only what speaks the SDK: the in-process server, the
 * `mcp__dorkos__` name it is listed under, the per-server timeout, which tools
 * load eagerly and what the rest are found by, and the tool-surface digest the
 * launch fingerprint pins. Every tool, its handler, tier, gate, audit and hold,
 * and the `dorkos://` resources, are handed in by startup as an
 * {@link InSessionToolReach}, so this folder imports nothing from the space side.
 *
 * @module services/runtimes/claude-code/mcp-tools
 */
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  InSessionLiveFacts,
  InSessionToolLaunch,
  InSessionToolReach,
  InSessionToolSession,
  InSessionToolSet,
} from './types.js';
import {
  ALWAYS_LOADED_TOOLS,
  alwaysLoadedToolsFor,
  loadsAgentToAgentTools,
} from './tool-exposure.js';
import {
  DORKOS_MCP_SERVER_NAME,
  HOME_SKILL_TOOL_NAME,
} from '../../../core/tool-names/tool-names.js';
import { DORKOS_MCP_TOOL_TIMEOUT_MS } from './tool-timeout.js';
import { recordToolSurface, type ToolSurfaceEntry } from './tool-surface.js';
import { sessionTurnFactsOf } from './session-turn-facts.js';
import { helperOfCall } from './helper-calls.js';
import { gatePermissionMode, neverAsks } from '../turn-permission.js';
import { STATUS_READ_MODES } from '../tool-gate/never-ask-status-reads.js';

export type {
  InSessionTool,
  InSessionToolLaunch,
  InSessionToolReach,
  InSessionToolSession,
  InSessionToolSet,
  InSessionToolTurn,
  InSessionCallLive,
  McpToolSession,
} from './types.js';
export { dorkosToolSurfaceOf } from './tool-surface.js';
export { helperCallMatcher, helperSpawnMatcher } from './helper-calls.js';

/**
 * Whether the session's reads answer narrowed right now, read at call time: its turn runs where the
 * status reads run unasked (Never ask, Ask first, Accept edits: DOR-3971, DOR-4601), or it is set
 * to Never ask under a stricter hold. A read that hands back words a stranger may have chosen
 * leaves them out when it does.
 *
 * @param session - The live session, when the server has one.
 */
function turnNarrowsReads(session: InSessionToolSession | undefined): boolean {
  if (session === undefined) return false;
  const live = { ...session, permissionMode: session.permissionMode };
  return neverAsks(live) || STATUS_READ_MODES.has(gatePermissionMode(live) ?? '');
}

/**
 * Claude Code's own facts about the calling chat, read off the live session per
 * call so resumable tools stay bound to the invoking session after an SDK rekey.
 * The tool's arguments never select any of them.
 *
 * @param session - The live session, when the server has one.
 * @param sessionId - The trigger session id.
 */
function liveFactsOf(
  session: InSessionToolSession | undefined,
  sessionId: string | undefined
): InSessionLiveFacts {
  return {
    ...(session?.cwd ? { cwd: session.cwd } : {}),
    // Every id the chat's turn levels may be kept under, read live, for the tasks tools (C9a).
    turnSessionIds: [session?.sdkSessionId, sessionId].filter((id): id is string => !!id),
    // Read live: an unasked read leaves out words a stranger may have chosen (DOR-4601).
    ...(turnNarrowsReads(session) ? { narrowedReads: true as const } : {}),
    // Read live and frozen for this call: whether the chat is at Full and whether a ceiling
    // holds the turn, so create_extension approves only what an agent at Full may (S2, C9b).
    ...(session ? { sessionTurnFacts: sessionTurnFactsOf(session) } : {}),
  };
}

/**
 * Register a tool set on an in-process server: each tool with its full input
 * object, its hints, and the loading metadata the SDK encodes for it, answered
 * by the set's own `call`.
 *
 * @param server - The real `McpServer` `createSdkMcpServer` built.
 * @param set - The tools to list and how a call runs.
 * @param alwaysLoaded - The tools that ride the turn-1 prompt (see `tool-exposure.ts`).
 * @param session - The live session, whose helper calls its hook noted (`helper-calls.ts`).
 * @returns Each registered tool as the tool-surface digest reads it.
 * @internal Exported for testing.
 */
export function registerInSessionTools(
  server: McpServer,
  set: InSessionToolSet,
  alwaysLoaded: ReadonlySet<string> = ALWAYS_LOADED_TOOLS,
  session?: InSessionToolSession
): ToolSurfaceEntry[] {
  const registered: ToolSurfaceEntry[] = [];
  for (const listed of set.tools) {
    // Let the SDK encode its own loading metadata; this descriptor is never
    // registered. The full object, not its raw shape, crosses registration.
    const exposure = tool(listed.name, listed.description, {}, async () => ({ content: [] }), {
      ...(alwaysLoaded.has(listed.name) ? { alwaysLoad: true } : {}),
      ...(listed.searchHint ? { searchHint: listed.searchHint } : {}),
    });
    server.registerTool(
      listed.name,
      {
        description: listed.description,
        inputSchema: listed.inputSchema,
        ...(listed.annotations ? { annotations: listed.annotations } : {}),
        ...(exposure._meta ? { _meta: exposure._meta } : {}),
      },
      async (
        args: Record<string, unknown>,
        extra?: { signal?: AbortSignal; _meta?: Record<string, unknown> }
      ) => {
        // Which helper made this call, if one did: a live fact, read at the call (C11-3).
        const helper = helperOfCall(session, extra?._meta);
        try {
          return await set.call(listed.name, args, extra?.signal, {
            ...(helper.helperId !== undefined ? { helperId: helper.helperId } : {}),
            ...(helper.spawnedAt !== undefined ? { helperSpawnedAt: helper.spawnedAt } : {}),
          });
        } finally {
          helper.done();
        }
      }
    );
    registered.push({
      name: listed.name,
      description: listed.description,
      inputSchema: listed.inputSchema,
    });
  }
  return registered;
}

/**
 * Create the `dorkos` MCP server for one SDK query.
 *
 * Called per query (via the runtime's `mcpServerFactory`) so each query gets a
 * fresh server instance. The tools, their calls and the `dorkos://` resources
 * come from `reach`, which startup composes; this adds Claude Code's live facts
 * of the calling chat to every call, hides the home skill tool (Claude Code
 * loads skills itself), decides which tools load eagerly, and records the
 * tool-surface digest against the instance.
 *
 * @param reach - DorkOS's tools for this server, handed in by startup.
 * @param launch - The session, identity and list decisions the launch made.
 */
export function createDorkOsToolServer(reach: InSessionToolReach, launch: InSessionToolLaunch) {
  const tools = reach({
    ...launch,
    hiddenToolNames: new Set([...launch.hiddenToolNames, HOME_SKILL_TOOL_NAME]),
    liveFacts: () => liveFactsOf(launch.session, launch.sessionId),
  });
  const server = createSdkMcpServer({
    // Not a label: Claude Code qualifies every tool on this server as
    // `mcp__<name>__<tool>`, so this string is half of what the model must type
    // to call anything here. `tool-names.ts` owns it and the prompt blocks render
    // from the same constant (DOR-1292).
    name: DORKOS_MCP_SERVER_NAME,
    version: '1.0.0',
    // This server's OWN per-call ceiling (SDK 0.3.248), rather than whatever
    // `MCP_TOOL_TIMEOUT` the subprocess happened to inherit. It is long because
    // one call here legitimately waits on a person — see the constant's module,
    // which derives it from the approval hold and explains why the old
    // environment floor is gone rather than kept beside it.
    timeout: DORKOS_MCP_TOOL_TIMEOUT_MS,
    tools: [],
  });
  // Which tools ride the turn-1 prompt (DOR-1337 / F8). The rule lives in
  // `loadsAgentToAgentTools` because `context-builder.ts` reads the same one to
  // decide whether to TELL the agent they are loaded, and the two must not drift.
  const alwaysLoaded = alwaysLoadedToolsFor(loadsAgentToAgentTools(tools.registeredAgent));
  // What a fresh launch of this server would list, recorded against this
  // instance so the launch fingerprint's `toolSurface` pin can tell a warm
  // process that lists something else to relaunch before its next turn
  // (DOR-2685, `tool-surface.ts`). Nothing new reaches the CLI.
  recordToolSurface(
    server.instance,
    registerInSessionTools(server.instance, tools, alwaysLoaded, launch.session)
  );
  // `createSdkMcpServer` hands back a real `McpServer` that it has not connected
  // yet, so resources can be registered on it here.
  tools.registerResources(server.instance);
  return server;
}
