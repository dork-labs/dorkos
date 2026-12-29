/**
 * Heartbeat Transport method factory (spec `heartbeats` §7.6): what an agent's
 * Heartbeat page reads, through the generated API client (DOR-5473).
 *
 * @module shared/lib/transport/heartbeat-methods
 */
import type { HeartbeatStatus, TriageCreditsChoice } from '@dorkos/shared/heartbeat-schemas';
import type { WakersOff } from '@dorkos/shared/waker-schemas';
import { createTransportApiClient } from './api-client';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';

/**
 * Create the heartbeat methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createHeartbeatMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // The document also lists each capability's 202 approval answer, which a
    // person's own call never gets; the casts keep today's types.
    async getAgentHeartbeat(agentId: string): Promise<HeartbeatStatus> {
      return (await api.call('heartbeat.view_page', { path: { agentId } })) as HeartbeatStatus;
    },
    async clearHeartbeatMark(agentId: string, version: string): Promise<{ cleared: true }> {
      return (await api.call('heartbeat.clear_file_mark', {
        path: { agentId },
        body: { version },
      })) as { cleared: true };
    },
    async chooseTriageCredits(useCredits: boolean): Promise<TriageCreditsChoice> {
      return (await api.call('heartbeat.choose_triage_credits', {
        body: { useCredits },
      })) as TriageCreditsChoice;
    },
    // The list comes in pages, longest off first (DOR-4982); the team page shows it whole.
    async listWakersOff(): Promise<WakersOff> {
      const read = async (cursor?: string) =>
        (await api.call('heartbeat.wakers_off', {
          query: { limit: LIST_PAGE_LIMIT, ...(cursor && { cursor }) },
        })) as WakersOff & { nextCursor: string | null };
      return { wakers: (await readAllPages(read, (page) => page.wakers, '/wakers-off')).rows };
    },
  };
}
