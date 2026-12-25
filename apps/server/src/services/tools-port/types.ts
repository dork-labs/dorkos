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
import type { WireComputerProof } from '../core/capabilities/wire/wire-proof.js';
import type { RunRuleView } from '../runs/run-types.js';
import type { FrozenTurnLevel } from '../runs/turn-levels/run-turn-levels.js';
import type { SourceCallDoor } from './sub-call.js';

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
type InProcessCallFacts = (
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
  /**
   * The helper agent that made the call, by the id its `task_started`
   * registered it under, when a helper made it (C11-3): Claude Code's hooks
   * name it, read at the call. Absent for a call on the main thread.
   */
  readonly backgroundWorkId?: string;
  /**
   * The helper was seen spawning (Claude Code's `SubagentStart`) after the
   * chat's running turn took its entry (C11-3): a helper the run never
   * registered counts as that run's only then.
   */
  readonly helperSpawnedInRun?: true;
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

/**
 * Who is calling from an agent computer over its proven channel (W12, spec
 * `space-computer-contract` §5.3). The home's call server builds it per call
 * from the connection and the computer's record (the proof), and the identity
 * of the agent the call names, which the run rule then checks against the run.
 * Nothing in it comes from the frame (security K1).
 */
export interface WireCaller {
  /** How the call reached the port. */
  readonly transport: 'wire';
  /** The computer, its boot and whether the owner linked it, as the home proved them. */
  readonly proof: WireComputerProof;
  /** The agent the call names, as the home knows it; the run rule checks the run is this agent's. */
  readonly identity: AgentIdentity;
  /** The agent's mesh id, as the call named it. */
  readonly agentId: string;
  /** The chat, as the call named it; the run rule checks the run is this chat's. */
  readonly sessionId: string;
  /**
   * Tools this caller is not shown: blocked by permission, not shown to its
   * runtime, refused by the wire table for this computer, or run on the
   * computer itself. A call to one by name reads exactly like a missing tool.
   */
  readonly hiddenToolNames: ReadonlySet<string>;
  /** The part of {@link hiddenToolNames} the caller's runtime is not shown yet. */
  readonly runtimeHiddenToolNames: ReadonlySet<string>;
  /**
   * How a call that needs a person's yes waits for it on the home, with no live chat: the
   * card is on the person's Needs you list. Absent, the call gets the check-back answer.
   */
  readonly hold?: Pick<InSessionSurface, 'approvals' | 'unattended' | 'stillBound'>;
}

/** Every caller the port answers. */
export type ToolsPortCaller = LoopbackCaller | InProcessCaller | WireCaller;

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
   * The capability id of the tool listed under this name, or `undefined` when
   * none is. The sub-call door reads it to pin each tool to its own inner tools
   * (§5.11).
   *
   * @param name - The tool's listed name.
   */
  capabilityIdOf(name: string): string | undefined;
  /**
   * Run one tool through the registry, which validates, gates, audits and
   * invokes it, under the caller's facts.
   *
   * @param name - A listed tool name.
   * @param input - The arguments, as the model sent them.
   * @param caller - Who the server proved is calling.
   * @param signal - Ends a held call; an in-process call may have none.
   * @param frozen - For a call from an ended run's background work, the level and
   *   marks that run ended at: the call is decided at those, or stricter (C11-3).
   * @param door - The handler's door to its inner tools, bound to this caller and run (§5.11).
   */
  invoke(
    name: string,
    input: unknown,
    caller: ToolsPortCaller,
    signal: AbortSignal | undefined,
    frozen?: FrozenTurnLevel,
    door?: SourceCallDoor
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
  /**
   * Whether the space holds the agent paused now, read from the space's own
   * pause service at the call. A live run's call is refused on it whatever the
   * run record or the computer says (spec `computer-side-starts-alone` §5.6,
   * Security M1b), so a computer that drops a pause's stop request still gets
   * no tool call through.
   *
   * @param agentId - The agent's mesh id.
   */
  agentPaused(agentId: string): boolean;
  /**
   * What the rule reads, and the one thing it writes, for a call from a run's
   * background work (C11-3). Absent, every such call is refused.
   */
  readonly background?: BackgroundCalls;
  /** What the rule reads for a call from an agent computer (W12). Absent, every such call is refused. */
  readonly wire?: WireRunReads;
}

/** The space side's reads for a call from an agent computer, each made at the call (W12). */
interface WireRunReads {
  /**
   * A run by its id, whatever its status, or `undefined` when there is none.
   *
   * @param runId - The run.
   */
  runById(runId: string): RunRuleView | undefined;
  /**
   * The computer record the agent is placed on, or `undefined` when it runs on
   * the home or has no placement.
   *
   * @param agentId - The agent's mesh id.
   */
  placementHostOf(agentId: string): string | undefined;
  /**
   * Whether the agent is being moved off the computer it is placed on (W18).
   *
   * @param agentId - The agent's mesh id.
   */
  leaving(agentId: string): boolean;
  /**
   * Whether the run is owned by exactly this computer's boot (`remoteRunOwner`'s
   * one comparison).
   *
   * @param ownerEpoch - The run's owner.
   * @param hostId - The computer record's id.
   * @param bootId - The boot.
   */
  isOwnedBy(ownerEpoch: string | null, hostId: string, bootId: string): boolean;
}

/** One finished helper call, of a live run or from an ended run's background work, for its record. */
export interface BackgroundCallDone {
  /** The run it belongs to. */
  readonly runId: string;
  /** The registered item it came from. */
  readonly backgroundWorkId: string;
  /** The calling agent. */
  readonly agentId: string;
  /** The tool's listed name. */
  readonly tool: string;
  /** How it came out. */
  readonly outcome: 'ok' | 'failed';
  /**
   * The call was decided as the chat's live run's own (a helper of the turn still
   * running): it is audited as that helper's, and is not the run's background metering.
   */
  readonly live?: true;
  /**
   * The marks an ended run's helper call was decided at: its frozen marks and
   * the chat's marks at the call, together. Its record carries these.
   */
  readonly marks?: FrozenTurnLevel['marks'];
}

/**
 * The space side's reads for a call from background work, each made at the
 * call (spec `computer-side-starts-alone` §5.1, conditions 1 to 5; C11-3). A
 * read that throws refuses the call with `tools_unavailable`, and nothing runs.
 */
export interface BackgroundCalls {
  /**
   * A run of the chat by its id, whatever its status, or `undefined` when the
   * chat has no such run.
   *
   * @param chatId - The chat, by any id it answers to.
   * @param runId - The run.
   */
  runOfChat(chatId: string, runId: string): RunRuleView | undefined;
  /**
   * Whether the run registered an item under this id as it started.
   *
   * @param runId - The run.
   * @param backgroundWorkId - The runtime's id for the item.
   */
  registered(runId: string, backgroundWorkId: string): boolean;
  /**
   * The runs of the chat that registered a helper under this id, any status.
   *
   * @param chatId - The chat, by any id it answers to.
   * @param backgroundWorkId - The runtime's id for the item.
   */
  runsRegistering(chatId: string, backgroundWorkId: string): readonly string[];
  /**
   * The level and marks the run's turn ended at, with any marks its background
   * work picked up since; `undefined` when none was frozen.
   *
   * @param runId - The run.
   */
  frozenLevel(runId: string): FrozenTurnLevel | undefined;
  /**
   * Whether a call from the run's background work can be recorded and counted
   * now: the audit trail is up and the run has its frozen level and marks. Asked before the
   * tool runs, so no background call runs unaudited.
   *
   * @param runId - The run.
   */
  recordable(runId: string): boolean;
  /**
   * The chat's marks now (an outsider's words read, a teammate's), read live at
   * the call, so an ended run's helper is decided at its frozen marks and these
   * together. `undefined` when the read cannot tell, and the call is refused; a
   * read that throws refuses it too.
   *
   * @param chatId - The chat, by the id the call names.
   * @param agentId - The calling agent's mesh id.
   */
  chatMarksNow(chatId: string, agentId: string): FrozenTurnLevel['marks'] | undefined;
  /**
   * Whether the agent is paused now.
   *
   * @param agentId - The agent's mesh id.
   */
  agentPaused(agentId: string): boolean;
  /**
   * Whether the agent's level now still admits the level a run ended at: false
   * once a person lowered it below that, or when it cannot be read.
   *
   * @param agentId - The agent's mesh id.
   * @param level - The level the run ended at.
   */
  agentLevelAdmits(agentId: string, level: FrozenTurnLevel['level']): Promise<boolean>;
  /**
   * Whether the run's chat has ended: the seat the run was created in is gone
   * (the room archived or deleted, the agent no longer its member, or the seat
   * moved to another chat), or the space moved the chat to a new one. Read from
   * the space's own records at the call; a run of a chat that held no seat has
   * no seat to lose. An unknown run, or a seat the record could not read, has ended.
   *
   * @param chatId - The chat, by the id the call names.
   * @param runId - The run the call names.
   */
  chatEnded(chatId: string, runId: string): boolean;
  /**
   * Record one finished helper call. From an ended run's background work: its
   * audit record, the run's metering from that record, and the marks it picked
   * up. Of a live run (`done.live`): its audit record only, naming the helper.
   * Never throws.
   *
   * @param done - The call.
   */
  called(done: BackgroundCallDone): void;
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
