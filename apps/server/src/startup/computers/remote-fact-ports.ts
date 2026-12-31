/**
 * What the home's run facts from other computers read of its own records
 * (spec `space-computer-contract` §5.2, §5.7; step W17): the chat's binding,
 * the boots it has heard, the agents synced to each computer, and how to stop
 * a run on one. Each run a computer opens, or tries to, is written to the
 * audit log, readable by the person who linked that computer, and so is each
 * that waits for the turn before it, once; past ten a minute from one
 * computer, the refused ones are counted instead, and the waiting ones too.
 *
 * @module startup/computers/remote-fact-ports
 */
import type { Db } from '@dorkos/db';
import { hostIdOfRef } from '@dorkos/shared/space-computers';
import { getRunRecord } from '../../services/runs/index.js';
import { logger } from '../../lib/logger.js';
import { homeComputers } from '../../services/core/hub-relay/index.js';
import { agentSync } from '../../services/core/hub-relay/agent-sync/agent-sync.js';
import { computerFaces } from '../../services/core/hub-relay/remote-face/computer-faces.js';
import { auditTrail, recordAudit } from '../../services/record/audit/audit-trail.js';
import { ChatComputerBindings } from '../../services/runs/remote-runs/chat-bindings.js';
import { remoteRunLeases } from '../../services/runs/remote-runs/remote-lease.js';
import type {
  RemoteFactPorts,
  RemoteRunOpened,
} from '../../services/runs/remote-runs/remote-facts.js';
import type { TurnRun } from '../../services/runs/run-store.js';
import { remoteRunOwner } from '../../services/runs/wire-receipts/remote-owner.js';
import { computerRecordOfRef } from '../space-computers.js';
import { createRefusalLimiter } from '../wire-tools/refusal-limit.js';
import {
  chatMarksKept,
  keepChatMarks,
  keepRunMarksOnChat,
  noteReadElsewhere,
} from './remote-chat-marks.js';
import { remoteTurnStarted } from './remote-clean-turn.js';
import { countRemoteFact } from './remote-turn-cost.js';
import { remoteTurnEnded } from './remote-turn-end.js';

/** Who reads a row about one computer: the person who linked it, when a person did. */
function readersOf(hostRef: string) {
  const record = computerRecordOfRef(hostRef);
  return {
    record,
    visibility: record?.linkedBy
      ? { visibility: 'participants' as const, participants: [record.linkedBy] }
      : {},
  };
}

/** What each kind of row says, and what a minute's rows past the limit say together. */
const ROWS = {
  opened: {
    action: 'hub.relay.run.opened',
    outcome: 'ok',
    summary: 'A computer started a turn on its own',
  },
  refused: {
    action: 'hub.relay.run.refused',
    outcome: 'refused',
    summary: 'A turn a computer started on its own was not recorded',
    more: 'More turns a computer started on its own were not recorded',
  },
  waiting: {
    action: 'hub.relay.run.waiting',
    outcome: 'ok',
    summary: 'A turn a computer started on its own waits for the one before it to end',
    more: 'More turns a computer started on its own wait for the ones before them to end',
  },
} as const;

/**
 * The agent of a run a computer opened, for its row. An agent the home did not
 * keep is still named, as leaving that computer when the home's own record says
 * so, else as that computer's word, so the run can be traced (W18).
 */
function agentWords(event: Exclude<RemoteRunOpened, { kind: 'waiting' }>): string {
  const named = event.namedAgentId;
  if (event.kind === 'opened' && event.agentId !== null) return `agent ${event.agentId}`;
  if (named === null) return 'agent not synced';
  const hostId = hostIdOfRef(event.hostId);
  return hostId !== null && agentSync()?.leavingFrom(hostId, named)
    ? `agent ${named}, leaving this computer`
    : `agent not synced; the computer named ${named}`;
}

/** The run's agent and what became of it, for the row's reason. */
function whatBecame(event: RemoteRunOpened): string[] {
  if (event.kind === 'waiting') return [`waits for run ${event.behind}`];
  return [agentWords(event), ...(event.kind === 'refused' ? [`refused: ${event.why}`] : [])];
}

/**
 * One audit row for a run a computer opened, one it was refused, or one that waits.
 *
 * @param event - The run, the computer and its boot, and what became of it.
 * @internal Exported for testing.
 */
export function recordRemoteRunOpened(event: RemoteRunOpened): void {
  const system = auditTrail()?.accounts.system();
  const { record, visibility } = readersOf(event.hostId);
  const { action, outcome, summary } = ROWS[event.kind];
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface: 'relay' },
    action,
    operation: 'create',
    outcome,
    summary,
    target: {
      type: 'run',
      id: event.runId,
      containerId: event.hostId,
      ...(record ? { name: record.name } : {}),
    },
    reason: [`boot ${event.bootId}`, `chat ${event.sessionId}`, ...whatBecame(event)].join('; '),
    // Read by whoever linked the computer, and by admins when nobody did.
    ...(record?.linkedBy ? visibility : { visibility: 'admins' as const }),
  });
}

/**
 * One audit row for the refused or waiting runs of one computer past a minute's limit.
 *
 * @param kind - Which of the two.
 * @param hostRef - The computer's record, as a `dork:host:` reference.
 * @param count - How many wrote no row of their own.
 */
function recordUnwritten(kind: 'refused' | 'waiting', hostRef: string, count: number): void {
  const system = auditTrail()?.accounts.system();
  const { record, visibility } = readersOf(hostRef);
  const { action, outcome, more } = ROWS[kind];
  const runs = count === 1 ? `1 more ${kind} run` : `${count} more ${kind} runs`;
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface: 'relay' },
    action,
    operation: 'create',
    outcome,
    summary: more,
    target: { type: 'computer', id: hostRef, ...(record ? { name: record.name } : {}) },
    reason: `${runs} from this computer in one minute ${count === 1 ? 'was' : 'were'} not recorded one by one`,
    ...(record?.linkedBy ? visibility : { visibility: 'admins' as const }),
  });
}

/**
 * Writes each run a computer opened, and at most ten refused and ten waiting
 * ones a minute from one computer. The rest are counted, and the next of that
 * kind after that minute, from any computer, writes how many there were.
 *
 * @param now - The clock (ms).
 */
function openedRecorder(now: () => number): (event: RemoteRunOpened) => void {
  const limits = { refused: createRefusalLimiter(now), waiting: createRefusalLimiter(now) };
  return (event) => {
    if (event.kind === 'opened') return recordRemoteRunOpened(event);
    const take = limits[event.kind].take(event.hostId);
    for (const passed of take.summaries) {
      recordUnwritten(event.kind, passed.hostId, passed.suppressed);
    }
    if (take.record) recordRemoteRunOpened(event);
  };
}

/**
 * One audit row for a mark that came after its run was over, and raised it or
 * a turn that followed it. Its chat is remembered as one that read outside words.
 *
 * @param run - The run the computer named.
 * @param hostRef - The computer's record, as a `dork:host:` reference.
 */
export function recordLateMark(run: Pick<TurnRun, 'id' | 'sessionId'>, hostRef: string): void {
  noteReadElsewhere(run.sessionId);
  const system = auditTrail()?.accounts.system();
  const { record, visibility } = readersOf(hostRef);
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface: 'relay' },
    action: 'hub.relay.run.marked_late',
    operation: 'modify',
    outcome: 'ok',
    summary: 'A computer said, after a turn ended, that it had read words from outside',
    target: {
      type: 'run',
      id: run.id,
      containerId: hostRef,
      ...(record ? { name: record.name } : {}),
    },
    reason: `chat ${run.sessionId}; came late`,
    ...(record?.linkedBy ? visibility : { visibility: 'admins' as const }),
  });
}

/**
 * The first report in a run of them that came ahead of the home's clock:
 * one audit row and one event on the computer's record.
 *
 * @param hostRef - The computer's record, as a `dork:host:` reference.
 */
export function recordReportsAhead(hostRef: string): void {
  const system = auditTrail()?.accounts.system();
  const { record, visibility } = readersOf(hostRef);
  record?.noteClockAhead();
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface: 'relay' },
    action: 'hub.relay.reports.ahead',
    operation: 'auth',
    outcome: 'refused',
    summary: 'A computer’s clock is ahead, so its reports wait until it is right',
    target: { type: 'computer', id: hostRef, ...(record ? { name: record.name } : {}) },
    ...(record?.linkedBy ? visibility : { visibility: 'admins' as const }),
  });
}

/**
 * One audit row for a computer's reports the home did not keep, since they were made longer ago
 * than it can tell a repeat from a new one: how many, never what they held.
 *
 * @param hostRef - The computer's record, as a `dork:host:` reference.
 * @param count - How many.
 */
export function recordReportsTooOld(hostRef: string, count: number): void {
  const system = auditTrail()?.accounts.system();
  const { record, visibility } = readersOf(hostRef);
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface: 'relay' },
    action: 'hub.relay.reports.too_old',
    operation: 'create',
    outcome: 'refused',
    summary: 'A computer sent reports more than 7 days old, so they were not kept',
    target: { type: 'computer', id: hostRef, ...(record ? { name: record.name } : {}) },
    reason: count === 1 ? '1 report was not kept' : `${count} reports were not kept`,
    ...(record?.linkedBy ? visibility : { visibility: 'admins' as const }),
  });
}

/**
 * The ports, over the machine store.
 *
 * @param db - The machine store.
 * @param channelOf - The channel id of the computer a host reference names, or `null`.
 * @param now - The clock (ms) refused runs are counted by; the wall clock when not given.
 */
export function remoteFactPorts(
  db: Db,
  channelOf: (hostRef: string) => string | null,
  now: () => number = Date.now
): RemoteFactPorts {
  const bindings = new ChatComputerBindings(db);
  const recordOpened = openedRecorder(now);
  return {
    leases: remoteRunLeases,
    hostOfChat: (sessionId) => bindings.get(sessionId)?.hostId ?? null,
    knownBoot: (hostId, bootId) => {
      const channel = channelOf(hostId);
      if (channel !== null && homeComputers.reports.latest(channel)?.bootId === bootId) return true;
      return getRunRecord()?.store.frozen.ownerSeen(remoteRunOwner(hostId, bootId)) ?? false;
    },
    // No sync means no agent is synced to any computer: each claim reads as nobody.
    keepAgents: (hostRef, claim) => {
      // The placements name a computer by its record's id, the facts by its reference.
      const hostId = hostIdOfRef(hostRef);
      const kept = hostId === null ? undefined : agentSync()?.claim(hostId, claim);
      return kept ?? { agentId: null, folderAgentId: null };
    },
    stopOn: (hostId, runId) => {
      const channel = channelOf(hostId);
      const face = channel === null ? null : computerFaces()?.for(channel);
      if (face?.kind !== 'remote') return;
      void face.face.stop(runId).catch((error: unknown) => {
        logger.warn('[SpaceComputers] could not stop a run a computer started', {
          error: (error as Error).name,
        });
      });
    },
    marksKept: chatMarksKept,
    unreadMarks: {
      chatsOn: (hostId) => bindings.chatsOn(hostId),
      keep: (sessionId) => {
        keepChatMarks(sessionId, { outsider: true });
        noteReadElsewhere(sessionId);
      },
    },
    opened: (event) => {
      if (event.kind === 'opened') keepRunMarksOnChat(event.runId);
      recordOpened(event);
    },
    turnStarted: remoteTurnStarted,
    turnEnded: remoteTurnEnded,
    saved: countRemoteFact,
  };
}
