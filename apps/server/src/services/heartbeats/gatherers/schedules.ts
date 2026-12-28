/**
 * The `schedules` gatherer (spec `heartbeats` §5): runs of the agent's own
 * schedules since its last beat that failed. A run refused a tool is not here:
 * its agent is told once per problem instead (DOR-4545,
 * `tasks/notices/refused-schedule-teller.ts`).
 *
 * @module services/heartbeats/gatherers/schedules
 */
import type { Change, GatherContext, Gatherer } from './types.js';

/** A run, as this gatherer reads it. */
export interface OwnRun {
  /** The run id. */
  id: string;
  /** The schedule's name. */
  taskName: string;
  /** When it ended (ISO 8601). */
  at: string;
}

/** Reads an agent's failed runs since a moment. */
export type OwnRunReader = (agentId: string, sinceIso: string | null) => OwnRun[];

/**
 * Build the gatherer.
 *
 * @param readRuns - Where runs are read.
 */
export function createSchedulesGatherer(readRuns: OwnRunReader): Gatherer {
  return async (ctx: GatherContext): Promise<Change[]> =>
    readRuns(ctx.agent.id, ctx.since).map((run) => ({
      gatherer: 'schedules',
      key: `run:${run.id}`,
      summary: `The "${run.taskName}" schedule failed.`,
      at: run.at,
      ref: { kind: 'run', id: run.id },
      signal: 'run-failed',
    }));
}
