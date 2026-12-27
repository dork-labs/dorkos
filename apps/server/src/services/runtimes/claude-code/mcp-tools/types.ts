import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { ZodObject } from 'zod';
import type { HomeResolution } from '@dorkos/shared/agent-facts';
import type { StreamEvent } from '@dorkos/shared/types';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { ToolNameTest } from '../../shared/policy/turn-tools-held.js';
import type { AgentSession } from '../agent-types.js';
import type { sessionTurnFactsOf } from './session-turn-facts.js';

/**
 * The live session the in-session tool server is built for, narrowed to what the
 * capability projection actually reads.
 *
 * It used to carry the window's UI state and the room this turn was answering
 * in. Both moved off it when the `ui` verbs became capabilities (spec
 * `canvas-agent-seat` §5): a fact that lives on one runtime's session object is
 * a fact the other two runtimes cannot have.
 */
export interface McpToolSession {
  /** The turn's outbound event queue, drained into the session's SSE stream. */
  eventQueue: StreamEvent[];
  /** Wakes the queue drainer after a push. */
  eventQueueNotify?: () => void;
  /**
   * Session working directory. Used to resolve the session's trusted Relay
   * sender identity (see `senderIdentityOf`) so relay tools inject a
   * server-derived `from` rather than trusting the LLM, and carried into every
   * capability call as the directory the caller is standing in.
   */
  cwd?: string;
  /**
   * The session's canonical SDK id, seeded to the request id at creation and
   * updated when the SDK init assigns the real id (see `session-store.ts`).
   * Resolved at CALL time by everything that reads it, so a first-turn rekey
   * never strands a call on the stale request UUID.
   */
  sdkSessionId?: string;
  /**
   * The mode the session's turn runs under RIGHT NOW: the live object's field,
   * which a scheduled run, a room turn, a person lowering it and a live PATCH
   * all write. `session_start` reads it as the ceiling of the chats this one may
   * start, so it must be read at CALL time, never copied when the tools are
   * built — a copy would let a chat lowered mid-turn start chats at its old level.
   */
  permissionMode?: string;
  /** The session's model, read at call time beside {@link permissionMode}. */
  model?: string;
  /**
   * The model Auto was confirmed for at the last launch (`AgentSession`'s field
   * of the same name). `permissionMode` can say `'auto'` while the turn runs at
   * `'default'`; this is how a reader tells the two apart. Read at call time.
   */
  autoModeConfirmedFor?: string;
  /**
   * The current turn's ceiling (`AgentSession`'s field of the same name), so a
   * chat held below its own level by a stranger's message starts nothing above
   * that. Read at call time.
   */
  turnPermissionCeiling?: TurnPermissionCeiling;
  /** The turn in flight's run record id, which its rules object is bound to (C16). Read at call time. */
  turnRunId?: string;
  /** The agent's level this turn starts from, for a chat that follows its agent up (DOR-3175). */
  turnLevelMode?: string;
  /** The ceiling background work from an earlier ceilinged turn still runs under. */
  backgroundPermissionCeiling?: TurnPermissionCeiling;
}

/**
 * The live session the in-session server is built for, with the two fields of
 * the runtime's session object its calls read at call time: the turn's
 * connector context (who is calling, for the connection tools) and whether
 * nobody can answer a card in this turn.
 */
export type InSessionToolSession = McpToolSession &
  Pick<AgentSession, 'connectorTurn' | 'unattendedApprovals'>;

/** What one build of the in-session server is for, as the launch decided it. */
export interface InSessionToolLaunch {
  /** The live session, or none for an introspection build. */
  readonly session?: InSessionToolSession;
  /** The trigger session id, read when the session has no runtime id yet. */
  readonly sessionId?: string;
  /** Whose identity the session carries, as the launch resolved it (DOR-2091). */
  readonly identity: HomeResolution;
  /**
   * Tools this agent is not shown because their permission resolves to Blocked
   * (spec `agent-permissions` D15). Left out of the list only; the gate refuses
   * a Blocked call whatever the list says.
   */
  readonly hiddenToolNames: ToolNameTest;
  /**
   * Whether to list the principal-bound connection tools, decided from facts
   * that hold for the whole session (DOR-2685).
   */
  readonly connectorTools: boolean;
}

/**
 * Claude Code's own facts about the calling chat, read off the live session at
 * the moment of a call and never from the tool's input. The startup side adds
 * them to the call's caller facts exactly as the glue used to.
 */
export interface InSessionLiveFacts {
  /** The directory the caller is standing in. */
  readonly cwd?: string;
  /** Every id the chat's turn levels may be kept under (C9a). */
  readonly turnSessionIds: string[];
  /** Whether a read leaves out words a stranger may have chosen (DOR-4601). */
  readonly narrowedReads?: true;
  /** The chat's frozen live facts (Security S2, C9b). */
  readonly sessionTurnFacts?: ReturnType<typeof sessionTurnFactsOf>;
}

/**
 * Claude Code's live facts of one call, read at the call, never from its input
 * (C11-3): the helper agent that made it, by the `agent_id` its hook named,
 * which is the id its `task_started` registered the helper under. Absent for a
 * call on the main thread.
 *
 * @internal Exported for testing.
 */
export interface InSessionCallLive {
  /** The helper's `agent_id`, when a helper made the call. */
  readonly helperId?: string;
  /** When that helper was seen spawning (`performance.now()`), when its `SubagentStart` was seen. */
  readonly helperSpawnedAt?: number;
}

/** One build of the in-session server, as the glue hands it to startup. */
export interface InSessionToolTurn extends InSessionToolLaunch {
  /** Claude Code's live facts of the calling chat, read per call. */
  readonly liveFacts: () => InSessionLiveFacts;
}

/** One tool the in-session server lists. */
export interface InSessionTool {
  /** The listed name, unqualified. */
  readonly name: string;
  /** What the tool does, as the model reads it. */
  readonly description: string;
  /** The full input object the SDK lists and checks calls against. */
  readonly inputSchema: ZodObject;
  /** A short phrase a deferred tool is found by, when it has one. */
  readonly searchHint?: string;
  /** The MCP hints the tool is listed with, when it carries any. */
  readonly annotations?: ToolAnnotations;
}

/** The tools one server lists, and how a call to one of them runs. */
export interface InSessionToolSet {
  /** Every listed tool, in list order. */
  readonly tools: readonly InSessionTool[];
  /**
   * Run one listed tool. The startup side holds the handler, the gate, the
   * audit and the hold; this answers in the MCP envelope the model reads.
   *
   * @param name - A listed tool name.
   * @param args - The arguments, as the SDK checked them.
   * @param signal - The SDK's per-call signal, when it sends one.
   * @param live - Claude Code's live facts of this one call: which helper made it, if one did.
   */
  call(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    live?: InSessionCallLive
  ): Promise<CallToolResult>;
}

/** Everything one build of the in-session server reaches on the space side. */
interface InSessionTools extends InSessionToolSet {
  /** Whether the session's identity is a registered agent (eager-loads the agent-to-agent tools). */
  readonly registeredAgent: boolean;
  /**
   * Register the read-only `dorkos://` resources on the server, scoped to this session.
   *
   * @param server - The server the SDK built.
   */
  registerResources(server: McpServer): void;
}

/**
 * DorkOS's tools for Claude Code's in-session server, handed in by startup (the
 * composition root) as one function: the glue imports nothing from the space
 * side (spec `computer-side-starts-alone` §5.1, C11).
 */
export type InSessionToolReach = (turn: InSessionToolTurn) => InSessionTools;
