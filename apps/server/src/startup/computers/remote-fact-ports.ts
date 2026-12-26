/**
 * What the home's run facts from other computers read of its own records
 * (spec `space-computer-contract` §5.2, §5.7; step W17): the chat's binding,
 * the boots it has heard, the agents synced to each computer, and how to stop
 * a run on one. Each run a computer opens, or tries to, is written to the
 * audit log, readable by the person who linked that computer; past ten a
 * minute from one computer, the refused ones are counted instead.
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
import { remoteTurnStarted } from './remote-clean-turn.js';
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

/**
 * One audit row for a run a computer opened, or one it was refused.
 *
 * @param event - The run, the computer and its boot, and the agent kept or why it was refused.
 * @internal Exported for testing.
 */
export function recordRemoteRunOpened(event: RemoteRunOpened): void {
  const system = auditTrail()?.accounts.system();
  const { record, visibility } = readersOf(event.hostId);
  const opened = event.kind === 'opened';
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface: 'relay' },
    action: opened ? 'hub.relay.run.opened' : 'hub.relay.run.refused',
    operation: 'create',
    outcome: opened ? 'ok' : 'refused',
    summary: opened
      ? 'A computer started a turn on its own'
      : 'A turn a computer started on its own was not recorded',
    target: {
      type: 'run',
      id: event.runId,
      containerId: event.hostId,
      ...(record ? { name: record.name } : {}),
    },
    reason: [
      `boot ${event.bootId}`,
      `chat ${event.sessionId}`,
      opened ? `agent ${event.agentId ?? 'not synced'}` : `refused: ${event.why}`,
    ].join('; '),
    // Read by whoever linked the computer, and by admins when nobody did.
    ...(record?.linkedBy ? visibility : { visibility: 'admins' as const }),
  });
}

/**
 * One audit row for the refused runs of one computer past a minute's limit.
 *
 * @param hostRef - The computer's record, as a `dork:host:` reference.
 * @param count - How many wrote no row of their own.
 */
function recordRefusalsUnwritten(hostRef: string, count: number): void {
  const system = auditTrail()?.accounts.system();
  const { record, visibility } = readersOf(hostRef);
  const runs = count === 1 ? '1 more refused run' : `${count} more refused runs`;
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface: 'relay' },
    action: 'hub.relay.run.refused',
    operation: 'create',
    outcome: 'refused',
    summary: 'More turns a computer started on its own were not recorded',
    target: { type: 'computer', id: hostRef, ...(record ? { name: record.name } : {}) },
    reason: `${runs} from this computer in one minute ${count === 1 ? 'was' : 'were'} not recorded one by one`,
    ...(record?.linkedBy ? visibility : { visibility: 'admins' as const }),
  });
}

/**
 * Writes each run a computer opened, and at most ten refused ones a minute
 * from one computer. The rest are counted, and the next refusal after that
 * minute, from any computer, writes how many there were.
 *
 * @param now - The clock (ms).
 */
function openedRecorder(now: () => number): (event: RemoteRunOpened) => void {
  const refusals = createRefusalLimiter(now);
  return (event) => {
    if (event.kind === 'opened') return recordRemoteRunOpened(event);
    const take = refusals.take(event.hostId);
    for (const passed of take.summaries) recordRefusalsUnwritten(passed.hostId, passed.suppressed);
    if (take.record) recordRemoteRunOpened(event);
  };
}

/**
 * One audit row for a mark that came after its run was over, and raised it or
 * a turn that followed it.
 *
 * @param run - The run the computer named.
 * @param hostRef - The computer's record, as a `dork:host:` reference.
 */
export function recordLateMark(run: Pick<TurnRun, 'id' | 'sessionId'>, hostRef: string): void {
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
    opened: openedRecorder(now),
    turnStarted: remoteTurnStarted,
    turnEnded: remoteTurnEnded,
  };
}
