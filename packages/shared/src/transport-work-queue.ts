/**
 * The work queue slice of the {@link Transport} port (DOR-3462): a person sees an
 * agent's queue settings, changes them, and stops every queue on this install.
 *
 * @module shared/transport-work-queue
 */
import type {
  SetWorkQueuesStoppedRequest,
  UpdateWorkQueueRequest,
  WorkQueue,
} from './work-queue-schemas.js';

/** The work queue methods every Transport implements. */
export interface WorkQueueTransport {
  /**
   * One agent's queue.
   *
   * @param agentId - The agent's Mesh id.
   */
  getWorkQueue(agentId: string): Promise<WorkQueue>;
  /**
   * Turn a queue on or off, or set its target.
   *
   * @param agentId - The agent's Mesh id.
   * @param body - What changes.
   */
  updateWorkQueue(agentId: string, body: UpdateWorkQueueRequest): Promise<WorkQueue>;
  /**
   * Stop every queue on this install, or lift the stop.
   *
   * @param stopped - Whether they are stopped.
   */
  setWorkQueuesStopped(stopped: boolean): Promise<SetWorkQueuesStoppedRequest>;
}
