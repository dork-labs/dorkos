/**
 * The Transport methods for an agent's memory tidy (DOR-4308, DOR-4312): its
 * status, its past tidies, its setting, tidy now, and Undo.
 *
 * @module shared/lib/transport/memory-tidy-methods
 */
import type {
  MemoryTidyMode,
  MemoryTidyRunsPage,
  MemoryTidyStatus,
} from '@dorkos/shared/memory-tidy';
import { createTransportApiClient } from './api-client';

/**
 * The methods.
 *
 * @param baseUrl - The API's base URL.
 */
export function createMemoryTidyMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async getMemoryTidyStatus(agentId: string): Promise<MemoryTidyStatus> {
      return (await api.call('memory.tidy_status', { path: { agentId } })) as MemoryTidyStatus;
    },

    async listMemoryTidyRuns(
      agentId: string,
      page: { limit?: number; cursor?: string } = {}
    ): Promise<MemoryTidyRunsPage> {
      return (await api.call('memory.tidy_runs', {
        path: { agentId },
        query: page,
      })) as MemoryTidyRunsPage;
    },

    async setMemoryTidyMode(
      agentId: string,
      mode: MemoryTidyMode | 'default'
    ): Promise<{ mode: MemoryTidyMode; inherited: boolean }> {
      return (await api.call('memory.tidy_mode', {
        path: { agentId },
        body: { mode },
      })) as { mode: MemoryTidyMode; inherited: boolean };
    },

    async runMemoryTidy(agentId: string): Promise<{ queued: boolean }> {
      return (await api.call('memory.tidy_now', { path: { agentId } })) as { queued: boolean };
    },

    async undoMemoryTidy(agentId: string, runId: string): Promise<{ undone: boolean }> {
      return (await api.call('memory.tidy_undo', {
        path: { agentId },
        body: { runId },
      })) as { undone: boolean };
    },
  };
}
