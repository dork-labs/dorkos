/**
 * The Transport methods for the load gate's waiting line (DOR-4209).
 *
 * @module shared/lib/transport/load-gate-methods
 */
import type { LoadGateJobAction, LoadGateWaitingLine } from '@dorkos/shared/load-gate-queue';
import { createTransportApiClient } from './api-client';

/** The operation behind each action on a waiting job. */
const JOB_ACTIONS = {
  'let-through': 'system.let_load_gate_job_through',
  urgent: 'system.mark_load_gate_job_urgent',
  front: 'system.move_load_gate_job_to_front',
} as const satisfies Record<LoadGateJobAction, string>;

/**
 * The methods.
 *
 * @param baseUrl - The API's base URL.
 */
export function createLoadGateMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async getLoadGateWaitingLine(): Promise<LoadGateWaitingLine> {
      return (await api.call('system.load_gate_waiting', {})) as LoadGateWaitingLine;
    },

    async actOnLoadGateJob(id: string, action: LoadGateJobAction): Promise<LoadGateWaitingLine> {
      return (await api.call(JOB_ACTIONS[action], {
        path: { jobId: id },
      })) as LoadGateWaitingLine;
    },
  };
}
