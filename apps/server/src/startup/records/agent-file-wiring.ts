/**
 * Joins the watch over agents' own instruction files (`services/record/agent-files`) to the turns
 * it follows, the marks it stores, the audit log and the heartbeats.
 *
 * What a version carries is stored and judged by the code a chat message's bound uses
 * (`chat-message-ceiling.ts`), so trusted sources and the "Outside text" setting apply to a file as
 * they do to a message.
 *
 * @module startup/records/agent-file-wiring
 */
import path from 'node:path';
import type { Db } from '@dorkos/db';
import type { AgentIdentityChange, MeshCore } from '@dorkos/mesh';
import { renderHeartbeatTemplate } from '@dorkos/operating-skills';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import { HEARTBEAT_TEMPLATE_IDS } from '@dorkos/shared/heartbeat-schemas';
import {
  rowCarriedSources,
  rowsCarryWords,
  rowsCeiling,
  rowsHoldOf,
  senderCeilingJson,
  type SentRow,
} from '../../services/conversations/chat-messages/chat-message-ceiling.js';
import { markCallerTurnWithSources } from '../../services/core/capabilities/mark-caller-turn.js';
import { setAgentFileSaved } from '../../services/core/operator/agent-files/agent-file-saved.js';
import { markEventsOf } from '../../services/core/turn-power/chat-outside-words.js';
import { carriedSourceKey } from '../../services/core/turn-power/mark-record/mark-source.js';
import {
  markRunningTurnOutsider,
  passedOnLevelOf,
} from '../../services/core/turn-power/turn-levels.js';
import { setHeartbeatHandedOver } from '../../services/mesh/doors/agent-current-capability.js';
import type { FileVersionPort } from '../../services/heartbeats/marked-file/file-version.js';
import {
  AgentFileVersions,
  type AgentFileVersion,
  type FileMark,
} from '../../services/record/agent-files/agent-file-versions.js';
import {
  AgentFileWatch,
  type AgentFileChange,
  type FileWriter,
  type WatchedAgent,
} from '../../services/record/agent-files/agent-file-watch.js';
import { currentAuditActor } from '../../services/record/audit/audit-context.js';
import { auditTrail, recordAudit } from '../../services/record/audit/audit-trail.js';
import { setAgentFileTurns } from '../../services/runtimes/shared/tools/outside-text-stream.js';
import { isDorkosTool } from '../../services/runtimes/shared/tools/record-tool-use.js';
import { callReadsFile } from '../../services/runtimes/shared/tools/marked-file-reads.js';
import { setMarkedFileReadNote } from '../../services/runtimes/shared/tools/outside-text-tools.js';
import { setBeatFileCarry } from '../../services/session/message-dispatcher/state.js';
import { heartbeatTurnMarks } from '../steps/capability-wiring/heartbeat-turn-marks.js';

/** Every text a `HEARTBEAT.md` template renders to. */
const TEMPLATE_TEXTS: ReadonlySet<string> = new Set(
  HEARTBEAT_TEMPLATE_IDS.flatMap((id) =>
    (['daily', 'weekly', 'off'] as const).map((report) => renderHeartbeatTemplate(id, { report }))
  )
);

/** A version's marks as the rows a chat message's are read from. */
const rowsOf = (marks: readonly FileMark[], toAgentPath: string, toSessionId?: string): SentRow[] =>
  marks.map(({ ceilingJson, fromAgentPath }) => ({
    ceilingJson,
    ...(fromAgentPath ? { fromAgentPath } : {}),
    toAgentPath,
    ...(toSessionId ? { toSessionId } : {}),
  }));

/** Whether these marks mark a heartbeat of the file's own agent now: a hold, or a teammate's chain. */
const markNow = (marks: readonly FileMark[], home: string): boolean =>
  rowsHoldOf(rowsOf(marks, home)) !== false || rowsCeiling(marks) !== undefined;

/** Whether a heartbeat of the file's own agent that runs from this version is marked by it now. */
const marked = (version: AgentFileVersion, home: string): boolean => markNow(version.marks, home);

/** The oldest mark a version still carries: whose words came first, and when. */
const firstMark = (version: AgentFileVersion, home: string): FileMark | undefined =>
  [...version.marks].reverse().find((mark) => markNow([mark], home));

/** Where a version's words came from. */
const sourcesOf = (version: AgentFileVersion) =>
  version.marks.flatMap((mark) => rowCarriedSources(mark.ceilingJson));

/** Who a change is recorded as made by: never the scope a turn happened to start in. */
function actorOf(change: AgentFileChange): AuditActor | undefined {
  const accounts = auditTrail()?.accounts;
  const home = change.editors[0]?.home;
  if (change.changedBy === 'person') return currentAuditActor()?.actor;
  if (change.changedBy !== 'agent') return accounts?.system();
  return home === undefined
    ? accounts?.unidentified('An agent DorkOS cannot name')
    : accounts?.agentAtHome(home);
}

/** What a change's row says, in one line. */
function summaryOf(change: AgentFileChange, isMarked: boolean): string {
  const name = `${change.agent.name}’s ${change.version.file}`;
  if (change.changedBy === 'unknown') return `${name} changed; DorkOS can’t say who changed it.`;
  if (change.changedBy === 'dorkos') return `${name} now holds DorkOS’s own template.`;
  const inMarked = change.editors.some(({ mark }) => mark && markNow([mark], change.agent.home));
  if (inMarked) return `Changed ${name} in a marked chat.`;
  return isMarked ? `Changed ${name}, which still carries a mark.` : `Changed ${name}.`;
}

/** Write a change's audit row: the file, the chat, and what marked it. */
function recordChange(change: AgentFileChange): string | undefined {
  const { agent, version, editors } = change;
  const actor = actorOf(change);
  if (!actor) return undefined;
  const isMarked = marked(version, agent.home);
  const sources = [...new Set(sourcesOf(version).map(carriedSourceKey))];
  const chat = editors[0]?.sessionId;
  const markEvents = editors.flatMap((editor) =>
    editor.mark ? markEventsOf(editor.sessionId) : []
  );
  return recordAudit({
    actor,
    source: { surface: 'system', ...(chat ? { sessionId: chat } : {}) },
    action: 'agent.file_changed',
    operation: change.change === 'first' ? 'create' : 'modify',
    target: {
      type: 'agent-file',
      id: `${agent.id}/${version.file}`,
      name: version.file,
      containerId: agent.id,
    },
    outcome: 'ok',
    change: [
      { field: 'version', after: version.contentHash.slice(0, 12) },
      { field: 'marked', after: isMarked },
      ...(sources.length > 0 ? [{ field: 'marked by', after: sources }] : []),
    ],
    ...(markEvents.length > 0 ? { links: { markEvents } } : {}),
    summary: summaryOf(change, isMarked),
    visibility: 'space',
  })?.id;
}

/** The heartbeats' side, once wired. */
let heartbeatVersions: FileVersionPort | undefined;

/** What the heartbeats read marks through: a turn's own, and its `HEARTBEAT.md`'s once wired. */
export function heartbeatMarks() {
  return { turnMarks: heartbeatTurnMarks, fileVersions: heartbeatVersions };
}

/** Set the heartbeats' port, and how a beat's launch reads what its file carries. */
function wireHeartbeats(
  watch: AgentFileWatch,
  versions: AgentFileVersions,
  agentOf: (id: string) => WatchedAgent | undefined
): void {
  // Beats waiting to start or running: a restart ends both, so memory is where they live.
  const beats = new Map<string, SentRow[]>();
  setBeatFileCarry({
    hold: (messageId) => rowsHoldOf(beats.get(messageId) ?? []),
    words: (messageId) => rowsCarryWords(beats.get(messageId) ?? []),
    ceiling: (messageId) => rowsCeiling(beats.get(messageId) ?? []),
  });
  const held = new WeakMap<object, readonly FileMark[]>();
  heartbeatVersions = {
    versionOf: (agentId, text) => {
      const version = watch.versionOf(agentId, 'HEARTBEAT.md', text);
      const agent = agentOf(agentId);
      if (!version || !agent) return undefined;
      const { contentHash, auditId } = version;
      const first = firstMark(version, agent.home);
      const file = {
        contentHash,
        auditId,
        marked: marked(version, agent.home),
        since: first?.at ?? null,
        sessionId: first?.sessionId ?? null,
      };
      held.set(file, version.marks);
      return file;
    },
    carry: ({ messageId, sessionId, agentId }, file) => {
      const marks = held.get(file) ?? [];
      const home = agentOf(agentId)?.home ?? '';
      if (marks.length > 0) beats.set(messageId, rowsOf(marks, home, sessionId));
      return () => void beats.delete(messageId);
    },
    clear: (agentId, version) => {
      const agent = agentOf(agentId);
      watch.versionOf(agentId, 'HEARTBEAT.md');
      if (!agent || !versions.clear(agentId, 'HEARTBEAT.md', version)) return false;
      recordAudit({
        action: 'agent.file_mark_cleared',
        operation: 'modify',
        target: {
          type: 'agent-file',
          id: `${agentId}/HEARTBEAT.md`,
          name: 'HEARTBEAT.md',
          containerId: agentId,
        },
        outcome: 'ok',
        change: [{ field: 'version', after: version.slice(0, 12) }],
        summary: `Cleared the mark on ${agent.name}’s HEARTBEAT.md.`,
        visibility: 'space',
      });
      return true;
    },
  };
}

/** Who asked for a save, from the current audit scope. */
function writerNow(agentOf: (id: string) => WatchedAgent | undefined): FileWriter | undefined {
  const scope = currentAuditActor();
  if (scope?.actor.kind === 'person') return { kind: 'person' };
  if (scope?.actor.kind !== 'agent' || !scope.sessionId) return undefined;
  const agentPath = agentOf(scope.actor.accountId)?.home;
  return { kind: 'agent', sessionId: scope.sessionId, agentPath };
}

/** Told when an agent is registered, moves or is removed, once wired. */
let agentChanged: ((change: AgentIdentityChange) => void) | undefined;

/**
 * Look at an agent's files the moment it is registered or its folder moves, while the person or chat
 * that asked for it is known. Called once Mesh is built, before it scans.
 *
 * @param mesh - Mesh.
 */
export function followAgentArrivals(mesh: Pick<MeshCore, 'onAgentsChanged'>): void {
  mesh.onAgentsChanged((change) => agentChanged?.(change));
}

/**
 * Start noticing changes to every registered agent's instruction files. Called once at boot, before
 * any turn runs, on the computer that keeps the agents' homes.
 *
 * @param db - The database.
 * @param mesh - Mesh, once it is built; until then there are no agents to watch.
 */
export function wireAgentFiles(db: Db, mesh: () => MeshCore | undefined): void {
  const versions = new AgentFileVersions(db);
  const agents = (): WatchedAgent[] =>
    (mesh()?.listWithPaths() ?? []).map((agent) => ({
      id: agent.id,
      name: agent.displayName ?? agent.name,
      home: agent.projectPath,
    }));
  const agentOf = (id: string) => agents().find((agent) => agent.id === id);
  const watch = new AgentFileWatch({
    versions,
    agents,
    markOf: (sessionId, agentPath) => {
      const ceilingJson = senderCeilingJson(
        { turnLevelOf: passedOnLevelOf },
        { sessionId, agentPath: agentPath ?? '' }
      );
      const carries =
        rowCarriedSources(ceilingJson).length > 0 || rowsCeiling([{ ceilingJson }]) !== undefined;
      if (!carries) return undefined;
      return { ceilingJson, ...(agentPath ? { fromAgentPath: agentPath } : {}), sessionId };
    },
    shipped: (file, text) => file === 'HEARTBEAT.md' && TEMPLATE_TEXTS.has(text),
    isDorkosTool,
    record: recordChange,
    now: () => Date.now(),
  });
  setAgentFileTurns((sessionId, place) => watch.openTurn(sessionId, place));
  setAgentFileSaved((agentId, file) => watch.wrote(agentId, file, writerNow(agentOf)));
  agentChanged = ({ kind, agentId, foundByScan }) => {
    if (kind === 'removed') return watch.left(agentId);
    const writer = writerNow(agentOf);
    // A chat that starts a scan did not pick the agents it finds.
    watch.arrived(agentId, foundByScan && writer?.kind === 'agent' ? undefined : writer);
  };
  setHeartbeatHandedOver((caller, agentId) => {
    const version = watch.versionOf(agentId, 'HEARTBEAT.md');
    if (version) markCallerTurnWithSources(caller, sourcesOf(version), 'agent.current');
  });
  setMarkedFileReadNote((runtime, sessionId, toolName, input, place) => {
    watch.look();
    for (const version of versions.allCarrying()) {
      const agent = version.file === 'HEARTBEAT.md' ? agentOf(version.agentId) : undefined;
      const at = agent && path.join(agent.home, '.dork', version.file);
      if (!at || !callReadsFile({ runtime, toolName, input, cwd: place.cwd }, at)) continue;
      for (const source of sourcesOf(version)) {
        markRunningTurnOutsider(sessionId, place.agentHome, source, {
          carried: true,
          ...(place.mayTrust === false ? { mayTrust: false } : {}),
        });
      }
    }
  });
  wireHeartbeats(watch, versions, agentOf);
}
