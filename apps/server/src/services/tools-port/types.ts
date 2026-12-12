/**
 * What the tools port is handed and who it answers (spec
 * `computer-side-starts-alone` §5.1, step C10-3).
 *
 * The port imports no other domain's code. Startup hands it the tools (a
 * {@link ToolSource} over the capability registry) and the run reads (a
 * {@link RunReads} over the run record), so the registry's gate, tier, area,
 * audit and invoke order stay exactly where they are, and the port adds only
 * the run rule and the list's limits. It answers two callers: the loopback
 * listener's ({@link LoopbackCaller}) and Claude Code's in-session server's
 * ({@link InProcessCaller}).
 *
 * @module services/tools-port/types
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolExposure } from '@dorkos/shared/tools-port';
import type { AgentIdentity } from '../core/agent-identity/index.js';
import type { CapabilityInvocationContext } from '../core/capabilities/index.js';
import type { InSessionSurface } from '../core/capabilities/mcp-projection.js';
import type { ServerPrincipalProof } from '../core/connections-lease/index.js';
import type { RunRuleView } from '../runs/run-types.js';

/**
 * Who is calling, as the loopback listener proved it: the bearer's principal,
 * bound to one turn binding, and the agent identity resolved from it. Built by
 * the server from the connection, never from anything the caller sent
 * (security K1), so the run rule checks the call's context against it.
 */
export interface LoopbackCaller {
  /** How the call reached the port. */
  readonly transport: 'loopback';
  /** The turn-bound principal; its claims are always a runtime's. */
  readonly principal: ServerPrincipalProof;
  /** The active agent identity resolved from the principal's path. */
  readonly identity: AgentIdentity;
  /**
   * Tools this caller is not shown: blocked by permission (spec
   * `agent-permissions` D15) or not yet shown to its runtime (C12). A call to
   * one by name reads exactly like a missing tool (security M3).
   */
  readonly hiddenToolNames: ReadonlySet<string>;
  /**
   * The part of {@link hiddenToolNames} the caller's runtime is not shown yet (the C12 groups,
   * and compaction on a runtime that cannot compact), without the tools a person Blocked. A
   * tool that reaches another by name refuses these; a Blocked tool goes through its gate.
   */
  readonly runtimeHiddenToolNames: ReadonlySet<string>;
}

/** Resolves the caller facts one in-process call carries, told the capability id and the call's signal. */
export type InProcessCallFacts = (
  capabilityId: string,
  signal?: AbortSignal
) => Promise<CapabilityInvocationContext | undefined>;

/**
 * Who is calling from Claude Code's in-session server, which runs in this
 * process (C11-2b). Startup builds it per call from the live session: the
 * agent the session's identity is registered as, the chat, and the run its
 * turn is running now (read from the session layer at the moment of the call,
 * never from the tool's input), plus the caller facts and the hold that
 * session's calls have always carried.
 */
export interface InProcessCaller {
  /** How the call reached the port. */
  readonly transport: 'in-process';
  /** The registered agent the session's identity resolves to. */
  readonly agentId: string;
  /** The chat, by the id its live run was found under. */
  readonly sessionId: string;
  /**
   * The run the chat's entry names at the call: the turn running now, or the
   * marker of the turn that ended last (C11-3). Absent when this process holds
   * neither (a restart, or no turn yet), and such a call is refused.
   */
  readonly runId?: string;
  /** The caller facts each call carries, resolved per call. */
  readonly facts: InProcessCallFacts;
  /** The in-session hold, without the call's own signal, when the session can hold. */
  readonly hold?: Omit<InSessionSurface, 'signal'>;
  /**
   * The tools the caller's runtime is not shown yet. A tool a person Blocked
   * is not among them: a call to one by name reaches its gate's refusal.
   */
  readonly runtimeHiddenToolNames: ReadonlySet<string>;
  /** Whether the launch lists the principal-bound connection tools. */
  readonly connectorTools: boolean;
}

/** Every caller the port answers. */
export type ToolsPortCaller = LoopbackCaller | InProcessCaller;

/** One tool as the registry advertises it on the in-session server. */
export interface SourceTool {
  /** The listed name. */
  readonly name: string;
  /** What the tool does, as the model reads it. */
  readonly description: string;
  /** The full input object, as JSON Schema. */
  readonly inputSchema: Record<string, unknown>;
  /** The hints the registry derives from the tool's tier and overrides. */
  readonly annotations: NonNullable<ToolExposure['annotations']>;
  /** Whether a successful answer also carries structured content. */
  readonly structured: boolean;
}

/** The tools, handed in by startup over the capability registry. */
export interface ToolSource {
  /** Every tool the in-session server advertises, in registry order. */
  tools(): readonly SourceTool[];
  /**
   * Whether an in-process caller can call a tool by this name: an in-session
   * tool, or a connection tool its launch lists. Answers by name alone, with
   * no schema built.
   *
   * @param name - The tool's name.
   * @param caller - Who is calling.
   */
  has(name: string, caller: InProcessCaller): boolean;
  /**
   * Run one tool through the registry, which validates, gates, audits and
   * invokes it, under the caller's facts.
   *
   * @param name - A listed tool name.
   * @param input - The arguments, as the model sent them.
   * @param caller - Who the server proved is calling.
   * @param signal - Ends a held call; an in-process call may have none.
   */
  invoke(
    name: string,
    input: unknown,
    caller: ToolsPortCaller,
    signal: AbortSignal | undefined
  ): Promise<CallToolResult>;
}

/** The run record's reads the run rule needs, handed in by startup. */
export interface RunReads {
  /**
   * The run a turn binding was linked to, whatever its status now.
   *
   * @param bindingId - The turn binding.
   */
  runOfBinding(bindingId: string): RunRuleView | undefined;
  /**
   * The chat's live run now, after retiring any whose owner is gone.
   *
   * @param chatId - The chat.
   */
  liveRunOf(chatId: string): RunRuleView | undefined;
}

/**
 * Thrown by a tool source when the call turned out not to be the caller's after all (a held
 * call whose turn binding was revoked while it waited, C10-5d). The port answers `not_your_run`
 * and runs nothing.
 */
export class ToolCallNotYours extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'ToolCallNotYours';
  }
}
