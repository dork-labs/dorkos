/**
 * The space services the record writers hand on to, registered by the boot
 * that builds them: today's functions, reached through a port rather than an
 * import, since `runs` imports no other service domain's code. The step that
 * moves a kind's producer registers its ports. A writer whose port is not
 * registered throws {@link RecordWriterNotReadyError}, which reaches the
 * producer's wrapper and is logged there: never a silent drop.
 *
 * @module services/runs/records/ports
 */
import type { ComputerRecordOf, HeldTurnLine } from '@dorkos/shared/computer-records';
import type { UserConfig } from '@dorkos/shared/config-schema';
import type { FullAction } from '../../core/turn-power/full-autonomy.js';
import type { ReadMarkSource } from '../../core/turn-power/live-outsider-turns.js';
import type { McpAuthEvidencePort } from '@dorkos/shared/mcp-auth-evidence';
import type { RuntimeToolCall } from '@dorkos/shared/space-turn-port';
import type { ActivityService } from '../../record/activity/activity-service.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import type { FailedSeatRecord } from '@dorkos/shared/turn-start-carries';
import type { TurnRun } from '../run-types.js';

/** An agent, as the space's own directory knows it. */
export interface RecordAgent {
  /** What to call it. */
  name: string;
  /** What a person called it, when they did: a Full-autonomy line's name for it. */
  displayName?: string;
  /** Its home folder. */
  path: string;
}

/** What a chat's own session record says about its agent. */
export type ChatAgentState = 'agent' | 'none' | 'unknown';

/** Which moment of a runtime's tool call a row records; absent, the call finished. */
export type ToolCallPhase = NonNullable<
  Extract<ComputerRecordOf<'tool_use'>['entry'], { via: 'tool_call' }>['phase']
>;

/** One relay row another computer reports, every word from the home's own table. */
export type ComputerRelayRow = Pick<
  RecordAuditInput,
  'action' | 'operation' | 'outcome' | 'summary' | 'target' | 'error' | 'change'
>;

/** One launch row another computer reports (S7), every word from the home's own table. */
type ComputerLaunchRow = Pick<
  RecordAuditInput,
  'action' | 'operation' | 'outcome' | 'summary' | 'target' | 'error' | 'change'
>;

/**
 * Who a computer's relay row names and who may read it, from the home's own
 * table keyed by the row's action (Security's C6 ruling), never from the record.
 */
export interface RelayRowWho {
  /** The home's owner (a relayed action a person took), or its system account (the computer's own event). */
  actor: 'owner' | 'system';
  /** The owner alone, or the home's admins. */
  readers: 'owner' | 'admins';
}

/**
 * The space's answer for a runtime's tool call with no live run (Security's
 * R1 ruling, `runless.ts`): never the computer's claim.
 */
export interface RunlessToolUse {
  /** The agent it was, or `null` for DorkOS (no agent, or a chat more than one agent ran in). */
  agentId: string | null;
  /** The runtime the chat ran on, or `null` when no run says. */
  runtime: string | null;
  /** Whether the computer claimed another actor or runtime: the row says so. */
  claimDiffered: boolean;
}

/**
 * What a writer knows beyond the record: the run it was checked against, if it names one.
 */
export interface RecordContext {
  /** The record's run, live and this computer's. */
  run?: TurnRun;
  /** A runtime's tool call with no live run: who the space says it was (R1). */
  runless?: RunlessToolUse;
  /** Whether the record came from this Mac's own in-process sink (compared by identity). */
  local?: boolean;
  /** The computer that reported it, when another computer did (step W14): its row says so. */
  reportedBy?: { via: 'computer'; hostId: string };
}

/** The services, each absent until its boot step registers it. */
export interface RecordPorts {
  /**
   * Whether the chat's own session record names an agent: `'agent'` when it
   * names one or the chat runs in an agent's folder, `'none'` when it
   * positively names none, `'unknown'` when the record cannot say. A runtime
   * acts for a chat only on `'none'`, or on `'unknown'` in an account notice
   * from this Mac's own sink (C11 K5, Security S-A on C13-3, `agentless.ts`).
   */
  chatAgent?: (chatId: string) => ChatAgentState;
  /**
   * The agent whose folder the chat runs in, by the space's own record of the chat, for a run that
   * names no agent: whose trusted sources and "Outside text" setting its reads go by, and what its
   * Activity line calls it. Never the record's word, and never who the run acts as.
   */
  chatFolderAgent?: (chatId: string) => (Partial<RecordAgent> & { path: string }) | undefined;
  /**
   * Every agent a chat's reads on this Mac may be judged by, from its launches' own identity checks:
   * homes, `undefined` for nobody. No list when the chat has launched no turn here.
   */
  readers?: (chatId: string) => readonly (string | undefined)[] | undefined;
  /** A read whose reader is one of several: it takes the strict side of each. */
  readByAny?: (
    chatId: string,
    homes: readonly (string | undefined)[],
    source: ReadMarkSource | undefined
  ) => void;
  /** The agent directory: a record's agent actor by its id, or `undefined` when unknown. */
  agentOf?: (agentId: string) => RecordAgent | undefined;
  /** The Activity feed. */
  activity?: Pick<ActivityService, 'emit'>;
  /** What the space calls an account, for a carried chat's line: its label, else its id. */
  accountLabel?: (accountId: string | null, runtime?: string) => string;
  /** The extension id of the space's registered account advisor, or `undefined` when none is. */
  advisor?: () => string | undefined;
  /**
   * `recordAudit`, its actor and source from the ambient audit scope.
   *
   * @returns Whether a row was written.
   */
  audit?: (input: Omit<RecordAuditInput, 'actor' | 'source'>) => boolean;
  /**
   * Another computer's relay row as an audit row (W14, C6): its actor and its
   * readers as `who` says, its source naming the computer.
   *
   * @returns Whether a row was written.
   */
  computerRelay?: (row: ComputerRelayRow, hostId: string, who: RelayRowWho) => boolean;
  /**
   * Another computer's launch row as an audit row (S7): the agent at
   * `agentPath` when its run vouched for it, else DorkOS's own; its source
   * names the computer.
   *
   * @returns Whether a row was written.
   */
  computerLaunch?: (row: ComputerLaunchRow, hostId: string, agentPath?: string) => boolean;
  /**
   * What DorkOS did to a held turn on another computer, as an audit row: by the
   * agent at `agentPath`, or an agent DorkOS cannot name; its source names the
   * computer.
   *
   * @returns Whether a row was written.
   */
  computerHeldTurn?: (
    line: HeldTurnLine,
    turn: { runtime: string; sessionId: string; agentPath?: string },
    hostId: string
  ) => boolean;
  /** Whether a chat is bound to that computer. */
  chatOn?: (chatId: string, hostId: string) => boolean;
  /**
   * A row about a mark in a chat of another computer's with no run, as an audit row: by the agent
   * at `agentPath`, else DorkOS's own; its source names the computer, and the chat when it is one of its.
   *
   * @returns Whether a row was written.
   */
  computerMarkRow?: (
    row: ComputerRelayRow,
    hostId: string,
    who: { agentPath?: string; sessionId?: string }
  ) => boolean;
  /**
   * Tie a chat's new id to the computer that reported it, with every limit the old id has.
   *
   * @returns `marked` when the new id holds an outside mark it did not hold before.
   * @throws When it cannot be tied yet, so the computer keeps the rename and sends it again.
   */
  carryRename?: (
    rename: { from: string; to: string; outside: boolean },
    hostId: string
  ) => 'marked' | 'tied';
  /** Whether this home placed the agent on that computer. */
  placedOn?: (agentId: string, hostId: string) => boolean;
  /** What this home calls a linked computer, or `undefined` when it has no name for it. */
  computerName?: (hostId: string) => string | undefined;
  /**
   * `recordRuntimeToolCall`, its actor the agent at `agentPath`, or an agent
   * DorkOS cannot name when there is none.
   */
  toolCall?: (
    call: Omit<RuntimeToolCall, 'actor' | 'target'> & {
      agentPath?: string;
      /** A call still running, or a helper started (W14): written under the same action, its summary from a fixed table. */
      phase?: ToolCallPhase;
      /** A call with no live run (R1): the row says so, and whether the computer claimed another actor. */
      runless?: { claimDiffered: boolean };
      /** A call that came once its run was over: the row says so, and when the computer says it was made. */
      cameLate?: { computerTime: number };
    },
    outcome: 'ok' | 'failed' | 'refused',
    error?: string
  ) => void;
  /** `markChatTurnOutsideText`: the chat's turn read outside text from a stream. */
  outsideText?: (chatId: string) => void;
  /** `recordFullAction`: a Full-autonomy action's Activity line. */
  fullAction?: (action: FullAction) => void;
  /** `logConfigWrite`: one config section's write. */
  configWrite?: (
    subsystem: string,
    section: keyof UserConfig,
    before: unknown,
    after: unknown
  ) => void;
  /**
   * `markRunningTurnOutsider`: the chat's running turn read outside text. With a call's id, a room's
   * file may be tied to its post until {@link readEnded}.
   */
  outsider?: (chatId: string, agentPath?: string, source?: ReadMarkSource, callId?: string) => void;
  /** `endRuntimeRead`: a call that read a room's file is over. */
  readEnded?: (chatId: string, callId: string) => void;
  /** Marks a cleared chat's turn with its launcher's sources, from the space's own record. */
  clearedRead?: (chatId: string, agentPath?: string) => void;
  /** A mark from another computer came after its run was over: one audit row (W17). */
  lateMark?: (run: TurnRun, hostId: string) => void;
  /** `noteRoomTurnWords(chatId, true)`: a room turn answered words from outside. */
  roomWords?: (chatId: string) => void;
  /**
   * `carryTurnLevel`: a chat's level merged, stricter, into the id it goes by
   * now. From another computer the new id must also be free or that
   * computer's own alias, decided from the space's own data (M3); throws to refuse.
   */
  carryLevel?: (fromChatId: string, toChatId: string, source: { local: boolean }) => void;
  /** Whether the space holds a record of a chat, under any id it answers to. */
  chatKnown?: (chatId: string) => boolean;
  /** `aliasTurnLevel`: a renamed chat's level and marks, merged stricter into its new id. */
  renamed?: (fromChatId: string, toChatId: string) => void;
  /** `recordMarkRefused`: a gate on the computer refused a tool because the turn is marked. */
  markRefused?: (
    turn: { sessionId: string; agentPath?: string },
    toolRef: string,
    gate: ComputerRecordOf<'mark_refused'>['gate']
  ) => void;
  /** `recordFailedSeatTurn`: a room chat's failed turn, kept for one recovery. */
  seatFailed?: (
    chatId: string,
    agentPath: string | undefined,
    failure: Omit<FailedSeatRecord, 'carry'>
  ) => void;
  /** `noteNonBeatMessage`: a message in the chat that is not a beat. */
  beatNoted?: (chatId: string) => void;
  /** The MCP revocation watch. */
  mcpEvidence?: McpAuthEvidencePort;
  /**
   * Renders and raises a notice from the space side's own notification
   * registry, with the record's agent from {@link agentOf} for a notice about one, and for a
   * sign-in the computer that holds it.
   */
  notice?: (
    record: ComputerRecordOf<'notice'>,
    agent: RecordAgent | undefined,
    computer?: { hostId: string; name: string }
  ) => void;
  /** Counts what a teammate turn cost against the rooms in the run's own marks. */
  teammateCost?: (run: TurnRun, costUsd: number | undefined) => void;
  /**
   * Moves the space rows a re-key moves, deciding from the space's own data
   * (`conversations/chat-origin/chat-rekey.ts`); throws to refuse.
   */
  chatRekeyed?: (record: ComputerRecordOf<'chat_rekeyed'>, source: { local: boolean }) => void;
  /**
   * Another computer's held trigger as an `agent.turn_held` audit row (W19):
   * the agent stamped from this side's own run, or unknown; the row names
   * the computer that reported it.
   */
  turnHeld?: (held: ComputerTurnHeldRow, agentId: string | undefined, hostId: string) => void;
}

/** A held trigger another computer reported, without any agent: the writer stamps that. */
interface ComputerTurnHeldRow {
  readonly via: ComputerRecordOf<'turn_held'>['via'];
  readonly sessionId: string;
  readonly runId?: string;
  readonly runtime: string;
}

/** A record's writer needs a port no boot step has registered. */
export class RecordWriterNotReadyError extends Error {
  /**
   * Name the kind and the missing port.
   *
   * @param kind - The record's kind.
   * @param port - The port it needs.
   */
  constructor(
    readonly kind: string,
    readonly port: keyof RecordPorts
  ) {
    super(`No ${port} port is registered, so a ${kind} record cannot be written.`);
    this.name = 'RecordWriterNotReadyError';
  }
}

/**
 * A registered port, or a loud failure naming it.
 *
 * @param ports - The registered ports.
 * @param name - The port the writer needs.
 * @param kind - The record's kind, for the failure.
 * @throws {@link RecordWriterNotReadyError} when the port is not registered.
 */
export function portOf<K extends keyof RecordPorts>(
  ports: RecordPorts,
  name: K,
  kind: string
): NonNullable<RecordPorts[K]> {
  const port = ports[name];
  if (port === undefined) throw new RecordWriterNotReadyError(kind, name);
  return port as NonNullable<RecordPorts[K]>;
}

let ports: RecordPorts = {};

/**
 * Register some of the services, keeping the rest.
 *
 * @param next - The services to register.
 */
export function setRecordPorts(next: RecordPorts): void {
  ports = { ...ports, ...next };
}

/**
 * Forget every service.
 *
 * @internal Exported for testing.
 */
export function resetRecordPorts(): void {
  ports = {};
}

/** The services registered now. */
export function recordPorts(): RecordPorts {
  return ports;
}
