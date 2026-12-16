/**
 * An agent's memory tidy, as a person reaches it from the agent's Memory page
 * (DOR-4308, DOR-4312): what the tidy did, its setting, tidy now, and Undo. A
 * slice of the `Transport` (`transport-slices.ts`).
 *
 * Whether an agent is tidied at all is a person's setting, kept by the server
 * and never in the agent's own manifest, so an agent can't change it.
 *
 * @module shared/transport-memory-tidy
 */
import type { MemoryTidyMode, MemoryTidyRunsPage, MemoryTidyStatus } from './memory-tidy.js';

/** Read and act on an agent's memory tidy. Person-only routes. */
export interface MemoryTidyTransport {
  /**
   * How full the agent's memory is, its tidy setting, and whether a tidy is
   * queued (`GET /api/agents/{agentId}/memory-tidy`).
   *
   * @param agentId - The agent's registry id.
   */
  getMemoryTidyStatus(agentId: string): Promise<MemoryTidyStatus>;
  /**
   * One page of the agent's past tidies, newest first
   * (`GET /api/agents/{agentId}/memory-tidy/runs`). Only the newest tidy that
   * changed the memory is `undoable`.
   *
   * @param agentId - The agent's registry id.
   * @param page - How many (1 to 50, default 10), and the last page's `nextCursor`.
   */
  listMemoryTidyRuns(
    agentId: string,
    page?: { limit?: number; cursor?: string }
  ): Promise<MemoryTidyRunsPage>;
  /**
   * Set how the agent's memory is tidied
   * (`POST /api/agents/{agentId}/memory-tidy/mode`). `'default'` clears the
   * agent's own setting, so it follows the default for every agent again.
   *
   * @param agentId - The agent's registry id.
   * @param mode - The new mode, or `'default'`.
   * @returns The mode now in force, and whether it is the default.
   */
  setMemoryTidyMode(
    agentId: string,
    mode: MemoryTidyMode | 'default'
  ): Promise<{ mode: MemoryTidyMode; inherited: boolean }>;
  /**
   * Queue a tidy now (`POST /api/agents/{agentId}/memory-tidy/runs`). It runs
   * once the agent has no turn going.
   *
   * @param agentId - The agent's registry id.
   */
  runMemoryTidy(agentId: string): Promise<{ queued: boolean }>;
  /**
   * Put the agent's memory back to before its newest tidy
   * (`POST /api/agents/{agentId}/memory-tidy/restores`). Only that one run, once.
   *
   * @param agentId - The agent's registry id.
   * @param runId - The run to undo: the one whose `undoable` is true.
   */
  undoMemoryTidy(agentId: string, runId: string): Promise<{ undone: boolean }>;
}
