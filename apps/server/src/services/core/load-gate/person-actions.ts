/**
 * The load gate as a person's doors use it (DOR-4209, DOR-4978): the waiting line as they see it,
 * and one action on one waiting job. The doors (`runtime-doors/this-computer-switches.ts`) reach it
 * through the computer side's reader, wired in by the composition layer, so they import no load
 * gate code.
 *
 * @module services/core/load-gate/person-actions
 */
import type { LoadGateJobAction, LoadGateWaitingLine } from '@dorkos/shared/load-gate-queue';
import type { JobActionResult } from './job-actions.js';
import type { LoadGate } from './load-gate.js';
import { waitingLineForPerson } from './person-view.js';
import { isTicketId } from './ticket-queue.js';

/** The part of the load gate a person's doors use. */
export type LoadGateForPerson = Pick<
  LoadGate,
  'waitingJobs' | 'letThrough' | 'markUrgent' | 'moveToFront'
>;

/** What one action did, and the agent whose job it was when this server holds its name. */
export interface PersonJobActionResult {
  readonly result: JobActionResult;
  readonly agentName?: string;
}

/** The line and the actions, over one gate. */
export interface LoadGateForPersonDoors {
  /** The waiting line, first in line first, as a person sees it. */
  loadGateLine(): LoadGateWaitingLine;
  /**
   * One action on one waiting job.
   *
   * @param action - Run it now, mark it urgent, or move it to the front.
   * @param id - The job's id, as the caller sent it.
   */
  actOnLoadGateJob(action: LoadGateJobAction, id: string): PersonJobActionResult;
}

const RUN: Record<LoadGateJobAction, (gate: LoadGateForPerson, id: string) => JobActionResult> = {
  'let-through': (gate, id) => gate.letThrough(id),
  urgent: (gate, id) => gate.markUrgent(id),
  front: (gate, id) => gate.moveToFront(id),
};

/**
 * The line and the actions over a gate.
 *
 * @param gate - The gate, read on every call (the server's own, or a suite's).
 */
export function loadGateForPerson(gate: () => LoadGateForPerson): LoadGateForPersonDoors {
  const line = () => waitingLineForPerson(gate().waitingJobs());
  return {
    loadGateLine: line,
    actOnLoadGateJob: (action, id) => {
      // Checked first, so an id that cannot be a job's never costs a read of the folder.
      if (!isTicketId(id)) return { result: 'invalid-id' };
      // Read before the action, from this server's memory only: the job leaves the line once it starts.
      const agentName = line().jobs.find((job) => job.id === id)?.agentName;
      const result = RUN[action](gate(), id);
      return agentName === undefined ? { result } : { result, agentName };
    },
  };
}
