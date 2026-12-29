/**
 * HTTP transport for a private chat source and its acknowledged draft, through
 * the generated API client (DOR-5473).
 */
import type {
  SessionAllocationReceipt,
  SessionAllocationSource,
  Transport,
} from '@dorkos/shared/transport';
import { z } from 'zod';
import { createTransportApiClient } from './api-client';

const allocationReceipt = z.object({ sessionId: z.uuid(), launchRef: z.uuid().optional() });

/** Bind the local server's existing source operations to the active transport. */
export function createSessionLocationMethods(
  baseUrl: string
): Pick<Transport, 'allocateSession' | 'createSessionLocation' | 'getSessionLocation'> {
  const api = createTransportApiClient(baseUrl);
  return {
    async createSessionLocation(cwd: string): Promise<{ id: string }> {
      // The document also lists the capability mount's 202 approval answer, which a
      // person's own call never gets; the cast keeps today's type.
      return (await api.call('sessions.save_location', { body: { cwd } })) as { id: string };
    },

    async allocateSession(source: SessionAllocationSource): Promise<SessionAllocationReceipt> {
      const result =
        source.kind === 'location'
          ? await api.call('sessions.create_location_chat', {
              path: { id: source.launchRef },
              body: {},
            })
          : await api.call('sessions.create_agent_chat', {
              body: { kind: 'registered-agent', agentId: source.agentId },
            });
      return allocationReceipt.parse(result);
    },

    async getSessionLocation(id: string): Promise<{ cwd: string }> {
      // The cast is for the approval answer, as above.
      return (await api.call('sessions.read_location', { path: { id } })) as { cwd: string };
    },
  };
}
