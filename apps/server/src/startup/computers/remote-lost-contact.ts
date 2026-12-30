/**
 * The home's lost-contact pass over its own record (spec
 * `space-computer-contract` §5.2 item 7; steps W15, W18): each remote run
 * whose lease ran out ends (`lost-contact.ts`), and its chat keeps the outsider
 * mark in the same write, since nobody can say what the turn read. A clean
 * start of the person's own ends that mark, as it ends any other.
 *
 * @module startup/computers/remote-lost-contact
 */
import { logger } from '../../lib/logger.js';
import { computerFaces } from '../../services/core/hub-relay/remote-face/computer-faces.js';
import { getRunRecord } from '../../services/runs/index.js';
import { endLostContact } from '../../services/runs/remote-runs/lost-contact.js';
import {
  remoteRunLeases,
  type RemoteLeases,
} from '../../services/runs/remote-runs/remote-lease.js';
import { keepChatMarks } from './remote-chat-marks.js';
import { countRemoteTurn } from './remote-turn-cost.js';

/**
 * End every remote run whose lease on the home ran out with no contact.
 *
 * @param leases - The home's leases of its remote runs.
 */
export function endRemoteRunsOutOfContact(leases: RemoteLeases = remoteRunLeases): void {
  const record = getRunRecord();
  if (!record) return;
  try {
    const release = (runId: string) => computerFaces()?.releaseRun(runId);
    const markChat = (sessionId: string) => keepChatMarks(sessionId, { outsider: true });
    const ended = endLostContact({ runs: record.store, leases, release, markChat });
    for (const runId of ended) countRemoteTurn(runId);
    if (ended.length > 0) logger.info('[SpaceComputers] lost contact with remote runs', { ended });
  } catch (error) {
    logger.warn('[SpaceComputers] could not end remote runs out of contact', {
      error: (error as Error).name,
    });
  }
}
