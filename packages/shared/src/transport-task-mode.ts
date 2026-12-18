/**
 * Putting back the mode one of our agents set on a running schedule without
 * asking (DOR-3703): the Undo on the notice DorkOS posts for it. Also a
 * schedule's runs, a page at a time (DOR-4982). Slices of the `Transport`
 * (`transport-slices.ts`).
 *
 * @module shared/transport-task-mode
 */
import type {
  ConnectorReadMatch,
  ListTaskRunsQuery,
  Task,
  TaskConnectorReadsResponse,
  TaskRunPage,
} from './types.js';

/** Read Task runs a page at a time. */
export interface TaskRunPageTransport {
  /**
   * One page of Task runs, newest first, with optional filters
   * (`GET /api/tasks/runs`). Pass a page's `nextCursor` back as `cursor` for
   * the next one; it is null on the last.
   *
   * @param opts - The filters, the page size and the cursor.
   */
  listTaskRuns(opts?: Partial<ListTaskRunsQuery>): Promise<TaskRunPage>;
}

/** Undo an agent's mode change on a scheduled task. */
export interface TaskModeUndoTransport {
  /**
   * Put back exactly what the agent's change a notice named replaced: its
   * mode, its prompt, or both (`POST /api/tasks/:id/undo-agent-mode`). A
   * person's action only: the server refuses any agent. Refused with
   * `conflict`, and a sentence (`message`) saying what the task runs as now, once
   * the task changed since the notice.
   *
   * @param taskId - The schedule.
   * @param notificationId - The notice whose Undo this is.
   */
  undoAgentTaskMode(taskId: string, notificationId: string): Promise<Task>;
  /**
   * Approve a task's SKILL file as it is now, lifting the cap a change outside
   * the task tools put on its runs (`POST /api/tasks/:id/approve-file`, M4). A
   * person's action only. Refused with `conflict` once the file
   * changed since the diff the person saw.
   *
   * @param taskId - The schedule.
   * @param capAt - When the cap the person saw first held (`Task.fileCap.at`), or
   *   `null` to approve the file as it is now while no cap stands (DOR-5060).
   * @param hash - The hash the diff they approved showed (`Task.fileCap.hash`,
   *   or `Task.fileReview.hash` with no cap).
   */
  approveTaskFile(taskId: string, capAt: string | null, hash: string): Promise<Task>;
  /**
   * What each of a schedule's `connector-reads` requests matches for the owner now: account,
   * operation and exact revision, or why it can't be approved (`GET
   * /api/tasks/:id/connector-reads`, DOR-4832). A person's read only.
   *
   * @param taskId - The schedule.
   */
  getTaskConnectorReads(taskId: string): Promise<TaskConnectorReadsResponse>;
  /**
   * Approve the matches the person saw (`POST /api/tasks/:id/connector-reads`). Refused with
   * `conflict` when one changed since. A person's action only.
   *
   * @param taskId - The schedule.
   * @param reads - Each read's request, account and exact revision, as shown.
   */
  approveTaskConnectorReads(
    taskId: string,
    reads: ConnectorReadMatch[]
  ): Promise<TaskConnectorReadsResponse>;
}
