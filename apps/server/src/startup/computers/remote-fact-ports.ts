/**
 * What the home's run facts from other computers read of its own records
 * (spec `space-computer-contract` §5.2, §5.7; step W17): the chat's binding,
 * the boots it has heard, the agents synced to each computer, and how to stop
 * a run on one. Each run a computer opens, or tries to, is written to the
 * audit log, readable by the person who linked that computer.
 *
 * @module startup/computers/remote-fact-ports
 */
import { eq, turnRuns, type Db } from '@dorkos/db';
import { hostIdOfRef } from '@dorkos/shared/space-computers';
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
import { remoteRunOwner } from '../../services/runs/wire-receipts/remote-owner.js';
import { computerRecordOfRef } from '../space-computers.js';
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
 * The agent of a run a computer opened, for its row. An agent the home did not
 * keep is still named, as leaving that computer when the home's own record says
 * so, else as that computer's word, so the run can be traced (W18).
 */
function agentWords(event: RemoteRunOpened): string {
  const named = event.namedAgentId;
  if (event.kind === 'opened' && event.agentId !== null) return `agent ${event.agentId}`;
  if (named === null) return 'agent not synced';
  const hostId = hostIdOfRef(event.hostId);
  return hostId !== null && agentSync()?.leavingFrom(hostId, named)
    ? `agent ${named}, leaving this computer`
    : `agent not synced; the computer named ${named}`;
}

/** One audit row for a run a computer opened, or one it was refused. */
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
      agentWords(event),
      ...(event.kind === 'refused' ? [`refused: ${event.why}`] : []),
    ].join('; '),
    // Read by whoever linked the computer, and by admins when nobody did.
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
 */
export function remoteFactPorts(
  db: Db,
  channelOf: (hostRef: string) => string | null
): RemoteFactPorts {
  const bindings = new ChatComputerBindings(db);
  return {
    leases: remoteRunLeases,
    hostOfChat: (sessionId) => bindings.get(sessionId)?.hostId ?? null,
    knownBoot: (hostId, bootId) => {
      const channel = channelOf(hostId);
      if (channel !== null && homeComputers.reports.latest(channel)?.bootId === bootId) return true;
      const owner = remoteRunOwner(hostId, bootId);
      return (
        db
          .select({ id: turnRuns.id })
          .from(turnRuns)
          .where(eq(turnRuns.ownerEpoch, owner))
          .get() !== undefined
      );
    },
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
    opened: recordRemoteRunOpened,
    turnEnded: remoteTurnEnded,
  };
}
