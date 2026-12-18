/**
 * The two row columns behind a schedule's connector reads (DOR-4832), and the rules a run gets
 * from them.
 *
 * `requested_connector_reads` is a cache of the file's `connector-reads`; every sync rewrites it.
 * `approved_connector_reads` is what a person approved; nothing but their approval writes it. A
 * run's rules are the approved reads whose request the file still makes, so a package update
 * that drops a read drops its approval, and one that adds a read waits for a yes.
 *
 * @module services/tasks/connector-reads/connector-read-columns
 */
import {
  approvedConnectorReadRule,
  isConnectorReadRequest,
} from '@dorkos/shared/connector-read-requests';
import { ApprovedConnectorReadSchema } from '@dorkos/shared/schemas';
import type { ApprovedConnectorRead, Task } from '@dorkos/shared/types';

/**
 * What every write that withdraws a person's approval of a schedule clears: its approved rules
 * and its approved connector reads together, so no read outlives the decision it was made for.
 */
export const CLEARED_RUN_GRANTS = { approvedAllow: null, approvedConnectorReads: null } as const;

/** {@link CLEARED_RUN_GRANTS} on a task a run is about to use, rather than on its row. */
export const CLEARED_TASK_RUN_GRANTS = {
  approvedAllow: null,
  approvedConnectorReads: undefined,
} as const satisfies Partial<Task>;

/**
 * The column value for a file's requests: each once, in the file's order, or NULL for none.
 *
 * @param requests - The parsed `connector-reads`, already checked by the schedule schema.
 */
export function requestedConnectorReadsColumn(requests: readonly string[] | undefined) {
  const unique = [...new Set(requests ?? [])];
  return unique.length > 0 ? JSON.stringify(unique) : null;
}

/**
 * The approvals column after a sync: only approvals for reads the file still asks for. A read
 * the file drops loses its approval for good, so adding it back later waits for a new yes.
 *
 * @param column - The stored approvals, or NULL.
 * @param requests - The file's `connector-reads` now.
 */
export function prunedApprovedConnectorReadsColumn(
  column: string | null,
  requests: readonly string[] | undefined
): string | null {
  const asked = new Set(requests ?? []);
  const kept = readApprovedConnectorReads(column).filter((read) => asked.has(read.request));
  return kept.length > 0 ? JSON.stringify(kept) : null;
}

/**
 * Read the requests column. A value this build can't read counts as no request.
 *
 * @param column - The stored JSON, or NULL.
 */
export function readRequestedConnectorReads(column: string | null): string[] {
  const parsed = parseJson(column);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((entry): entry is string => {
    return typeof entry === 'string' && isConnectorReadRequest(entry);
  });
}

/**
 * Read the approvals column. An entry this build can't read is dropped, never widened.
 *
 * @param column - The stored JSON, or NULL.
 */
export function readApprovedConnectorReads(column: string | null): ApprovedConnectorRead[] {
  const parsed = parseJson(column);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry) => {
    const read = ApprovedConnectorReadSchema.safeParse(entry);
    return read.success ? [read.data] : [];
  });
}

/**
 * The exact read rules a run of this task gets: one per {@link liveConnectorReads} entry.
 *
 * @param task - The task, with its agent, requests and approvals.
 */
export function connectorReadRulesOf(
  task: Pick<Task, 'agentId' | 'requestedConnectorReads' | 'approvedConnectorReads'>
): string[] {
  return liveConnectorReads(task).map((read) =>
    approvedConnectorReadRule(read.connectionId, read.operationRevisionId)
  );
}

/**
 * The approved reads that still apply: approved for the schedule's own agent, for a request its
 * file still makes.
 *
 * @param task - The task, with its agent, requests and approvals.
 */
export function liveConnectorReads(
  task: Pick<Task, 'agentId' | 'requestedConnectorReads' | 'approvedConnectorReads'>
): ApprovedConnectorRead[] {
  const requested = new Set(task.requestedConnectorReads ?? []);
  return (task.approvedConnectorReads ?? []).filter(
    (read) => requested.has(read.request) && read.agentId === task.agentId
  );
}

function parseJson(column: string | null): unknown {
  if (!column) return null;
  try {
    return JSON.parse(column) as unknown;
  } catch {
    return null;
  }
}
