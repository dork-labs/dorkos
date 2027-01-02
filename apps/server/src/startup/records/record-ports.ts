/**
 * The space services a computer's notice, mark, seat, beat, config, audit,
 * tool-call and Full-autonomy records reach (steps C13-3, C13-4 and C13-5),
 * registered as the run record's writer ports.
 *
 * Each port is the function the producer called before it reported a record,
 * so a record leaves exactly the rows the direct call did (R1). A carried
 * level from another computer is decided from the space's own data, as a
 * re-key is (`conversations/chat-origin/carried-level.ts`).
 *
 * @module startup/records/record-ports
 */
import type { Db } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import {
  chatAgentStateOf,
  sessionAgentOf,
} from '../../services/core/agent-identity/session-agent.js';
import { logConfigWrite } from '../../services/core/operator/config-write.js';
import { recordFullAction } from '../../services/core/turn-power/full-autonomy.js';
import { accountAdvisorOwner } from '../../services/core/usage/account-advisor.js';
import { noteRoomTurnWords } from '../../services/core/turn-power/outside-words.js';
import {
  aliasTurnLevel,
  carryTurnLevel,
  markRunningTurnOutsider,
  noteWordsWithoutSource,
} from '../../services/core/turn-power/turn-levels.js';
import { chatRecordKnown } from '../../services/core/turn-power/continuation-hold.js';
import { createCarriedLevel } from '../../services/conversations/chat-origin/carried-level.js';
import { noteNonBeatMessage } from '../../services/heartbeats/beat-turns.js';
import { writeComputerNotice } from '../../services/notifications/computer-records/notice-port.js';
import { markChatTurnOutsideText } from '../../services/runtimes/shared/tools/outside-text-stream.js';
import { writeTurnMarkedRow } from '../../services/record/audit/turn-marked-rows.js';
import {
  setTurnMarkedSink,
  setTurnStartedSink,
} from '../../services/core/turn-power/mark-record/mark-record.js';
import {
  endRuntimeRead,
  markRuntimeRead,
} from '../../services/core/turn-power/mark-record/tied-reads.js';
import { markReadBySeveral } from '../../services/core/turn-power/mark-record/several-readers.js';
import { everyIdOf } from '../../services/session/resolution/session-key-registry.js';
import { launchHomeOf } from '../../services/core/turn-power/turn-rules/launch-home.js';
import { writeTurnMemoryContext } from './memory-context-port.js';
import {
  chatHoldsOutsideText,
  chatReadSources,
  clearedReadOwed,
  recordToPassOn,
  sendingChatHolds,
} from '../../services/core/turn-power/chat-outside-words.js';
import {
  setCanvasFilePlace,
  setCanvasWriterHolds,
  setCanvasWriterRecord,
  setCanvasWriterSources,
} from '../../services/canvas/index.js';
import { outsideFileTests } from '../../services/runtimes/shared/tools/outside-file-places.js';
import { outsideTextSourceOf } from '../../services/runtimes/shared/tools/outside-text-source.js';
import { setClearedReadOwed } from '../../services/runtimes/shared/tools/cleared-file-reads.js';
import { writeMarkOutcomeRow } from '../../services/record/audit/mark-outcome-rows.js';
import {
  recordMarkRefused,
  setMarkOutcomeSink,
  settleMarkCard,
} from '../../services/core/turn-power/mark-record/mark-outcomes.js';
import { setApprovalAnsweredListener } from '../../services/core/approvals/approval-settle.js';
import { auditTrail, recordAudit } from '../../services/record/audit/audit-trail.js';
import { agentPause } from '../../services/mesh/pause/agent-pause.js';
import { AGENT_PAUSED_CODE } from '@dorkos/shared/mesh-schemas';
import { operationOf } from '../../services/record/audit/tool-call-row.js';
import {
  isDorkosTool,
  isFinished,
  recordRuntimeToolCall,
} from '../../services/runtimes/shared/tools/record-tool-use.js';
import { recordFailedSeatTurn } from '../../services/rooms/reseat/failed-seat-record.js';
import { setRelayAuditWriter } from '../../services/core/session-relay/relay-audit.js';
import { relayAuditWriterOnTrail } from './relay-audit-writer.js';
import { setLaunchAuditWriter } from '../../services/session/launch/launch-audit.js';
import { accountLabelOf } from '../../services/session/fleet/carry-over.js';
import { relayOwnerActor } from '../../services/core/session-relay/live-deps.js';
import { setLiveRunRead } from '../../services/core/record-producer/record-producer.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { getRunRecord } from '../../services/runs/index.js';
import { liveRunReadOf } from './live-run-read.js';
import { wireRunlessMarks } from './runless-marks.js';
import { nativeChats } from '../computers/renames/native-chats.js';
import { remoteRenames } from '../computers/renames/rename-remote.js';
import { remoteRunlessPorts } from '../computers/runless-remote.js';
// declares the tool-call producer at boot so requireRecordSink covers it; W20 replaces this with the real install
import '../../services/core/record-producer/tool-call-records.js';
import {
  setRecordPorts,
  type RecordPorts,
  type ToolCallPhase,
} from '../../services/runs/records/index.js';
import { openLocalRecords } from '../../services/runs/records/local-records.js';
import { setLocalRecords } from '../../services/runs/run-bindings.js';
import { requireRecordSink } from '../../services/session/turn-port/index.js';
import { computerNameOfRef, wireComputerReads } from '../space-computers.js';
import { chatRekeyDeps } from '../space-views.js';

/**
 * Whether a chat's own session record names an agent (Security S-A on C13-3),
 * as `session-agent` resolves it: the recorded agent, or an agent's home its
 * folder resolves to, is an agent; a known folder that is no agent's is none;
 * no known folder, a refused folder or a failed read is unknown.
 *
 * @param db - The DorkOS database.
 * @param chatId - The chat.
 * @internal Exported for testing.
 */
export function chatAgentOf(db: Db, chatId: string): 'agent' | 'none' | 'unknown' {
  try {
    const state = chatAgentStateOf(db, chatId);
    if (state.kind === 'agent') return 'agent';
    return state.kind === 'nobody' ? 'none' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * The home of the agent whose folder a chat runs in, from the chat's own session record
 * ({@link chatAgentOf}'s `'agent'`), or `undefined` when it names none or cannot be read.
 *
 * @param db - The DorkOS database.
 * @param chatId - The chat.
 */
function chatHomeOf(db: Db, chatId: string): string | undefined {
  try {
    return sessionAgentOf(db, chatId);
  } catch {
    return undefined;
  }
}

/**
 * Every agent a chat's reads may be judged by: its launches' own, and the one the chat's record
 * holds when its last launch goes by that (`LaunchHome.byRecord`).
 *
 * @param db - The DorkOS database.
 * @param chatId - The chat.
 */
function readersOfChat(db: Db, chatId: string): readonly (string | undefined)[] | undefined {
  const launched = launchHomeOf(chatId);
  if (!launched?.byRecord) return launched?.readers;
  const recorded = everyIdOf(chatId).map((id) => chatHomeOf(db, id));
  return [...new Set([...launched.readers, ...recorded])];
}

/**
 * A computer's tool call, recorded as `recordRuntimeToolCall` records it: by the
 * agent at its home, or, with no home, by an agent DorkOS cannot name, named
 * as `toolActorOf` names one.
 *
 * @param call - The call, with the checked agent's home when it has one.
 * @param outcome - How it came out.
 * @param error - What went wrong, when it failed.
 * @public C13's tool-call record writer (specs/computer-side-starts-alone/02-specification.md
 *   §5.5, DOR-5152). {@link wireRecordPorts} wires it here; its own test imports it.
 */
export const writeRuntimeToolCall: NonNullable<RecordPorts['toolCall']> = (
  { agentPath, phase, runless, cameLate, ...call },
  outcome,
  error
) => {
  const accounts = auditTrail()?.accounts;
  if (!accounts) return;
  // With no run and no agent the space can name, it is DorkOS's, never a guess (R1).
  const actor =
    agentPath !== undefined
      ? accounts.agentAtHome(agentPath)
      : runless
        ? accounts.system()
        : accounts.unidentified(`A ${call.runtime} session outside any agent's home`);
  const reason = runless
    ? runlessReason(runless.claimDiffered)
    : cameLate && lateReason(cameLate.computerTime);
  if (phase === undefined) {
    recordRuntimeToolCall({ ...call, actor, ...(reason ? { reason } : {}) }, outcome, error);
    return;
  }
  // Another computer's call still running, or its helper started (W14): one action, the
  // summary from this table, never from the record's word (Security, W14-5 shapes). A call
  // already recorded as finished is never said to be running after it, whatever the order.
  if (isDorkosTool(call.runtime, call.name)) return;
  const helper = phase === 'helper_started';
  if (!helper && isFinished(call)) return;
  recordAudit({
    actor,
    source: {
      surface: 'runtime-tool',
      runtime: call.runtime,
      sessionId: call.sessionId,
      toolCallId: call.toolCallId,
      ...call.reportedBy,
    },
    action: 'runtime.tool_used',
    operation: helper ? 'execute' : operationOf(call.name),
    // A helper's later calls name it (`causedBy: helper:<id>`), so its row is the helper.
    target: helper ? { type: 'helper', id: call.toolCallId } : null,
    outcome: 'ok',
    ...(reason ? { reason } : {}),
    summary: PHASE_SUMMARY[phase](call.name),
  });
};

/** What a row with no run says (R1): that the call named none, and when its caller read otherwise. */
function runlessReason(claimDiffered: boolean): string {
  return claimDiffered
    ? 'The call named no turn, and the computer’s account of who made it differs from DorkOS’s own record'
    : 'The call named no turn';
}

/** The last moment a date can hold, in epoch milliseconds: a computer's word may be past it. */
const LAST_DATE_MS = 8.64e15;

/**
 * What a row that came once its run was over says: that it came late, and when the computer says
 * the call was made. That is the computer's own clock; the row's time is this home's.
 */
function lateReason(computerTime: number): string {
  const said =
    computerTime <= LAST_DATE_MS
      ? `the computer says it was made at ${new Date(computerTime).toISOString()}`
      : 'the computer gave no time that can be read';
  return `Came after its turn ended; ${said}`;
}

/** What a row in each phase says, around the tool's already-cleaned name. */
const PHASE_SUMMARY: Record<ToolCallPhase, (name: string) => string> = {
  still_running: (name) => `Began ${name}; no result before the reply ended`,
  helper_started: () => 'Started a helper',
};

/** An agent another computer's held trigger cannot be stamped with: never guessed. */
const UNKNOWN_HELD_AGENT = { id: 'unknown', name: 'an unknown agent' } as const;

/**
 * Another computer's held trigger as an `agent.turn_held` audit row (W19): the
 * row this Mac writes for its own held turns (`mesh/pause/agent-pause.ts`), the
 * agent the run record stamped or unknown, and its source naming the computer.
 *
 * @internal Exported for testing.
 */
export const writeComputerTurnHeld: NonNullable<RecordPorts['turnHeld']> = (
  held,
  agentId,
  hostId
) => {
  const system = auditTrail()?.accounts.system();
  // Named only while the space still holds it paused; otherwise the row says unknown.
  const agent = (agentId ? agentPause()?.pausedAgent(agentId) : undefined) ?? UNKNOWN_HELD_AGENT;
  const surface = held.via === 'message' ? 'app' : held.via === 'schedule' ? 'task' : 'system';
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface, runtime: held.runtime, sessionId: held.sessionId, via: 'computer', hostId },
    action: 'agent.turn_held',
    operation: 'execute',
    target: { type: 'agent', id: agent.id, name: agent.name },
    outcome: 'refused',
    error: AGENT_PAUSED_CODE,
    summary: `Held a turn on another computer for ${agent.name}: it is paused`,
  });
};

/**
 * Another computer's relay row, as an audit row (W14 M2, C6): its source names
 * the computer. A relay event is acted by this home's system account; a
 * relayed action a person took is the home's own owner's, named from this
 * home's trail, never from the record. Who reads it comes from the home's
 * table keyed by the action: the owner alone, or the admins.
 *
 * @param row - The row in the home's own words.
 * @param hostId - The computer that reported it.
 * @param who - Its actor and readers, from the home's own table.
 * @returns Whether a row was written.
 * @internal Exported for testing.
 */
export const writeComputerRelay: NonNullable<RecordPorts['computerRelay']> = (row, hostId, who) => {
  const accounts = auditTrail()?.accounts;
  if (!accounts) return false;
  const owner = relayOwnerActor();
  return (
    recordAudit({
      ...row,
      actor: who.actor === 'owner' ? owner : accounts.system(),
      source: { surface: 'relay', via: 'computer', hostId },
      ...(who.readers === 'admins'
        ? { visibility: 'admins' as const }
        : { visibility: 'participants' as const, participants: [owner.accountId] }),
    }) !== undefined
  );
};

/**
 * What DorkOS did to a held turn on another computer, as the row this Mac
 * writes for its own (`record/audit/tool-call-row.ts`), its source naming the computer.
 *
 * @param line - The row's words, from the shared table.
 * @param turn - The run's runtime, chat and agent home, when it has one.
 * @param hostId - The computer that reported it.
 * @returns Whether a row was written.
 * @internal Exported for testing.
 */
export const writeComputerHeldTurn: NonNullable<RecordPorts['computerHeldTurn']> = (
  { reason, ...line },
  { agentPath, ...turn },
  hostId
) => {
  const accounts = auditTrail()?.accounts;
  if (!accounts) return false;
  return (
    recordAudit({
      ...line,
      actor:
        agentPath !== undefined
          ? accounts.agentAtHome(agentPath)
          : accounts.unidentified(`A ${turn.runtime} session outside any agent's home`),
      source: { surface: 'runtime-tool', ...turn, via: 'computer', hostId },
      target: null,
      ...(line.outcome === 'refused' ? { error: reason } : { reason }),
    }) !== undefined
  );
};

/**
 * Another computer's launch row, as an audit row (S7): acted by the agent at
 * its home when its run vouched for it, else by this home's system account,
 * never a person; its source names the computer.
 *
 * @param row - The row in the home's own words.
 * @param hostId - The computer that reported it.
 * @param agentPath - The vouched agent's home, when there is one.
 * @returns Whether a row was written.
 * @internal Exported for testing.
 */
export const writeComputerLaunch: NonNullable<RecordPorts['computerLaunch']> = (
  row,
  hostId,
  agentPath
) => {
  const accounts = auditTrail()?.accounts;
  if (!accounts) return false;
  return (
    recordAudit({
      ...row,
      actor: agentPath !== undefined ? accounts.agentAtHome(agentPath) : accounts.system(),
      source: { surface: 'system', via: 'computer', hostId },
    }) !== undefined
  );
};

/**
 * Register the record writers' agent directory, notice, mark, seat, beat,
 * config, audit, tool-call, Full-autonomy and advisor ports, then check that every record
 * kind a producer reports has a sink (R4). Called once by each boot, after
 * the audit trail and Activity are wired and before any runtime registers, so
 * no producer reports before its writer can write (the shell guard's first
 * notice included).
 *
 * @param db - The DorkOS database, for the space's rows on a carried level's new id.
 * @param meshCore - Mesh, read when a record names an agent; absent until it is built.
 */
export function wireRecordPorts(db: Db, meshCore: () => MeshCore | undefined): void {
  // The relay's own rows on this Mac's audit trail, as the owner's (C6).
  setRelayAuditWriter(relayAuditWriterOnTrail);
  // A launch for a caller other than the person, on this Mac's audit trail, as today (S7).
  setLaunchAuditWriter((row) => {
    recordAudit(row);
  });
  // A computer-side record names its chat’s live run and that run’s own actor (W14).
  const storeOf = () => getRunRecord()?.store;
  setLiveRunRead(liveRunReadOf(storeOf));
  // And what a refusal or a rename leaves in a chat with no known run.
  wireRunlessMarks(db, storeOf);
  // Why each turn was marked, into the audit log (spec `fewer-asks` §5.1).
  setTurnMarkedSink(writeTurnMarkedRow);
  // What memory context every turn starts with, marked or not (W4).
  setTurnStartedSink((turn) => void writeTurnMemoryContext(turn));
  // Whether a chat that writes a canvas document held outside words then (§6): the chat send's
  // own rule, unknown chats holding, or the chat holding outside text at all.
  setCanvasWriterHolds(
    (sessionId) => sendingChatHolds(sessionId, false) || chatHoldsOutsideText(sessionId)
  );
  // And where its words came from then, by the rule a room post records its writers by (§8.2.1).
  setCanvasWriterSources(chatReadSources);
  setCanvasWriterRecord(recordToPassOn);
  // A file document in temp, Downloads or a room's attachments carries that folder's source, as a
  // runtime's own read of the file names it.
  setCanvasFilePlace((path) =>
    outsideFileTests().holds(path)
      ? outsideTextSourceOf('claude-code', 'Read', { file_path: path })
      : null
  );
  // Which chats a person cleared of their launcher's carried mark, and what their file reads
  // still owe the launcher (Fewer asks item 12): the runtimes' read checks ask through this.
  setClearedReadOwed(clearedReadOwed);
  // What each mark cost: refusals, and the cards it raised with their answers (§5.2–§5.5).
  setMarkOutcomeSink(writeMarkOutcomeRow);
  setApprovalAnsweredListener(settleMarkCard);
  const computers = wireComputerReads(db);
  setRecordPorts({
    agentOf: (agentId) => {
      const mesh = meshCore();
      const agent = mesh?.get(agentId);
      const name = agent?.name;
      const displayName = agent?.displayName;
      const path = mesh?.getProjectPath(agentId);
      return name !== undefined && path !== undefined
        ? { name, path, ...(displayName ? { displayName } : {}) }
        : undefined;
    },
    chatAgent: (chatId) => chatAgentOf(db, chatId),
    chatFolderAgent: (chatId) => {
      const launched = launchHomeOf(chatId);
      const home = launched ? launched.home : chatHomeOf(db, chatId);
      if (home === undefined) return undefined;
      const { name, displayName } = meshCore()?.getByPath(home) ?? {};
      return { path: home, ...(name ? { name } : {}), ...(displayName ? { displayName } : {}) };
    },
    readers: (chatId) => readersOfChat(db, chatId),
    readByAny: (chatId, homes, source) =>
      markReadBySeveral(markRunningTurnOutsider, chatId, homes, source),
    notice: writeComputerNotice,
    configWrite: logConfigWrite,
    audit: (input) => recordAudit(input) !== undefined,
    toolCall: writeRuntimeToolCall,
    computerRelay: writeComputerRelay,
    turnHeld: writeComputerTurnHeld,
    computerLaunch: writeComputerLaunch,
    fullAction: recordFullAction,
    advisor: accountAdvisorOwner,
    // A carried chat's line names each account by the space's own label (C6).
    accountLabel: (accountId, runtime) => accountLabelOf(accountId, null, runtime),
    outsider: (chatId, agentPath, source, callId) =>
      // A read that names no source always marks: no trusted entry or switch can cover it.
      source === undefined
        ? markRunningTurnOutsider(chatId, agentPath, source)
        : markRuntimeRead(markRunningTurnOutsider, chatId, agentPath, source, callId),
    readEnded: (chatId, callId) => endRuntimeRead(markRunningTurnOutsider, chatId, callId),
    // The launcher's sources are the space's own to name; with none on record, an unknown one.
    clearedRead: (chatId, agentPath) => {
      const owed = clearedReadOwed(chatId)?.sources ?? [{ kind: 'unknown' as const }];
      for (const source of owed) markRunningTurnOutsider(chatId, agentPath, source);
    },
    // The record names no source: the computer's stream saw a read it did not name.
    outsideText: (chatId) => markChatTurnOutsideText(chatId, { kind: 'unknown' }),
    // It can land mid-turn, after the start was read (Fewer asks §8.2): an unknown source too.
    roomWords: (chatId) => {
      noteRoomTurnWords(chatId, true);
      noteWordsWithoutSource(chatId);
    },
    computerHeldTurn: writeComputerHeldTurn,
    ...remoteRunlessPorts(db),
    carryRename: remoteRenames(db, {
      storeOf,
      native: nativeChats(() => runtimeRegistry.listRuntimes()),
      modesOf: (type) =>
        runtimeRegistry.has(type)
          ? runtimeRegistry.get(type).getCapabilities().permissionModes
          : undefined,
    }),
    placedOn: (agentId, hostId) => computers.placementHostOf(agentId) === hostId,
    computerName: computerNameOfRef,
    chatKnown: chatRecordKnown,
    renamed: aliasTurnLevel,
    markRefused: (turn, toolRef, gate) => recordMarkRefused(turn, toolRef, gate),
    carryLevel: createCarriedLevel(db, chatRekeyDeps(), carryTurnLevel),
    seatFailed: recordFailedSeatTurn,
    beatNoted: noteNonBeatMessage,
  });
  // This Mac's own sink writes its records with the space's writers.
  setLocalRecords(openLocalRecords);
  requireRecordSink();
}
