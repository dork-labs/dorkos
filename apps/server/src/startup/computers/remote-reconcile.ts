/**
 * The runs this home sent a computer, reconciled with each status it applies
 * (steps W15 and W17): same-boot reconciliation, then the decide step for an
 * earlier boot's runs. A run that starts awaiting its computer, and each one
 * the decide step decides, is written to the audit log.
 *
 * @module startup/computers/remote-reconcile
 */
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { logger } from '../../lib/logger.js';
import { homeComputers } from '../../services/core/hub-relay/index.js';
import { computerFaces } from '../../services/core/hub-relay/remote-face/computer-faces.js';
import { recordAudit } from '../../services/record/audit/audit-trail.js';
import { getRunRecord } from '../../services/runs/index.js';
import { remoteRunLeases } from '../../services/runs/remote-runs/remote-lease.js';
import type { TurnRun } from '../../services/runs/run-store.js';
import {
  applyRemoteStatus,
  decideEarlierBoots,
} from '../../services/runs/remote-runs/status-handler.js';
import { keepChatMarks } from './remote-chat-marks.js';
import { chatOver } from './remote-renewals.js';
import { recordedControls } from './remote-run-controls.js';

/** The runs written down as awaiting their computer, so each is told once. */
const awaiting = new Set<string>();

/** One audit row for a run of a computer's earlier boot. */
function recordLeftover(runId: string, hostId: string, what: 'awaiting' | string): void {
  recordAudit({
    action: what === 'awaiting' ? 'hub.relay.run.awaiting' : 'hub.relay.run.decided',
    operation: 'execute',
    outcome: 'ok',
    target: { type: 'run', id: runId, containerId: hostId },
    summary:
      what === 'awaiting'
        ? 'A run waits for its computer, which restarted'
        : 'A run its computer’s restart left was decided',
    ...(what === 'awaiting' ? {} : { reason: what }),
  });
}

/**
 * Reconcile the runs this home sent a computer with the status it just
 * applied (step W15, `status-handler.ts`): only runs this home sent to that
 * very boot are acted on.
 *
 * @param recordId - The computer's record, by the join rule; `null` when none.
 * @param computerId - The computer's channel id.
 * @internal Exported for testing.
 */
export function reconcileRemoteRuns(recordId: string | null, computerId: string): void {
  const record = getRunRecord();
  const report = homeComputers.reports.latest(computerId);
  if (!record || !report || recordId === null) return;
  try {
    const hostId = hostRefOf(recordId);
    const deps = {
      runs: record.store,
      leases: remoteRunLeases,
      // A run back in line or decided is let go on its face: its next start renders fresh.
      release: (runId: string) => computerFaces()?.release(computerId, runId),
      stop: async (runId: string): Promise<InterruptReceipt> => {
        const face = computerFaces()?.for(computerId);
        if (face?.kind !== 'remote') return { outcome: 'unconfirmed', runtime: 'unknown' };
        return recordedControls(face.face, hostId).stop(runId);
      },
      stopTried: (runId: string): boolean => {
        const face = computerFaces()?.for(computerId);
        return face?.kind !== 'remote' || face.face.stopTried(runId);
      },
      awaiting,
      onAwaiting: (runId: string) => recordLeftover(runId, hostId, 'awaiting'),
      chatEnded: (run: TurnRun) => chatOver(run.sessionId, run.id),
      markChat: (sessionId: string) => keepChatMarks(sessionId, { outsider: true }),
    };
    applyRemoteStatus(deps, hostId, report.runs);
    const decided = decideEarlierBoots(deps, hostId, report.runs);
    for (const one of decided) recordLeftover(one.runId, hostId, one.decision);
    if (decided.length > 0) {
      logger.info('[SpaceComputers] decided runs of a computer’s earlier boot', { decided });
    }
  } catch (error) {
    // The next status reconciles again; nothing here is lost by waiting for it.
    logger.warn('[SpaceComputers] could not reconcile a computer’s runs', {
      error: (error as Error).name,
    });
  }
}
