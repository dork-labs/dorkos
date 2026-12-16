/**
 * Tasks scheduler Transport methods factory, through the generated API client
 * where a call is plain JSON (DOR-5473).
 *
 * @module shared/lib/transport/task-methods
 */
import type {
  Task,
  TaskRun,
  CreateTaskInput,
  UpdateTaskRequest,
  TriggerTaskRequest,
  ListTaskRunsQuery,
  TaskRunPage,
  TaskTemplate,
  CancelTaskRunResponse,
  ConnectorReadMatch,
  TaskConnectorReadsResponse,
} from '@dorkos/shared/types';
import { createTransportApiClient } from './api-client';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';

/** Create all Tasks scheduler methods bound to a base URL. */
export function createTasksMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  // The document also lists the capability mount's 202 approval answer, which a
  // person's own call never gets; the casts keep today's types.
  return {
    // The list comes in pages, in its own order (DOR-4982); every screen shows it whole.
    async listTasks(): Promise<Task[]> {
      const read = async (cursor?: string) =>
        (await api.call('tasks.view_list', {
          query: { limit: LIST_PAGE_LIMIT, ...(cursor && { cursor }) },
        })) as { tasks: Task[]; nextCursor: string | null };
      return (await readAllPages(read, (page) => page.tasks, '/tasks')).rows;
    },

    async createTask(opts: CreateTaskInput): Promise<Task> {
      return (await api.call('tasks.create', { body: opts })) as Task;
    },

    // `effort: null` clears a schedule's effort, so it reaches the wire as sent.
    async updateTask(id: string, opts: UpdateTaskRequest): Promise<Task> {
      return (await api.call('tasks.update', { path: { id }, body: opts })) as Task;
    },

    async deleteTask(id: string): Promise<{ success: boolean }> {
      return (await api.call('tasks.delete', { path: { id } })) as { success: boolean };
    },

    async undoAgentTaskMode(taskId: string, notificationId: string): Promise<Task> {
      return (await api.call('tasks.undoAgentMode', {
        path: { id: taskId },
        body: { notificationId },
      })) as Task;
    },

    async approveTaskFile(taskId: string, capAt: string | null, hash: string): Promise<Task> {
      return (await api.call('tasks.approveFile', {
        path: { id: taskId },
        body: capAt === null ? { hash } : { capAt, hash },
      })) as Task;
    },

    async getTaskConnectorReads(taskId: string): Promise<TaskConnectorReadsResponse> {
      return (await api.call('tasks.view_connector_reads', {
        path: { id: taskId },
      })) as TaskConnectorReadsResponse;
    },

    async approveTaskConnectorReads(
      taskId: string,
      reads: ConnectorReadMatch[]
    ): Promise<TaskConnectorReadsResponse> {
      return (await api.call('tasks.approveConnectorReads', {
        path: { id: taskId },
        body: { reads },
      })) as TaskConnectorReadsResponse;
    },

    // A run with no permission mode sends no body.
    async triggerTask(id: string, opts?: TriggerTaskRequest): Promise<{ runId: string }> {
      return (await api.call('tasks.trigger', {
        path: { id },
        ...(opts?.permissionMode ? { body: opts } : {}),
      })) as { runId: string };
    },

    // One page, newest first; the caller follows `nextCursor` (DOR-4982).
    async listTaskRuns(opts?: Partial<ListTaskRunsQuery>): Promise<TaskRunPage> {
      return (await api.call('tasks.view_runs', {
        query: {
          scheduleId: opts?.scheduleId,
          status: opts?.status,
          limit: opts?.limit,
          cursor: opts?.cursor,
        },
      })) as TaskRunPage;
    },

    async getTaskRun(id: string): Promise<TaskRun> {
      return (await api.call('tasks.view_run', { path: { id } })) as TaskRun;
    },

    async cancelTaskRun(id: string): Promise<CancelTaskRunResponse> {
      return (await api.call('tasks.cancel_run', {
        path: { id },
        body: { status: 'cancelled' },
      })) as CancelTaskRunResponse;
    },

    // Stays hand-written: `GET /api/tasks/templates` has no operationId (DOR-5473).
    async getTaskTemplates(): Promise<TaskTemplate[]> {
      return (await api.call('tasks.list_templates', {})) as TaskTemplate[];
    },
  };
}
