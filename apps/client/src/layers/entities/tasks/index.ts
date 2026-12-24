/**
 * Tasks entity — domain hooks for task scheduling and run data fetching.
 *
 * @module entities/tasks
 */
export { useTasksEnabled, useTasksEnabledState } from './model/use-tasks-config';
export {
  useTasks,
  useCreateTask,
  useUpdateTask,
  useUndoAgentTaskMode,
  useApproveTaskFile,
  useDeleteTask,
  useTriggerTask,
  TASKS_KEY,
  PACKAGE_OWNED_SCHEDULE_CODE,
} from './model/use-tasks';
export { useTasksSync } from './model/use-tasks-sync';
export {
  useTaskConnectorReads,
  useApproveTaskConnectorReads,
} from './model/use-task-connector-reads';
export {
  useTaskRuns,
  useInfiniteTaskRuns,
  useTaskRun,
  useCancelTaskRun,
  useActiveTaskRunCount,
  useRecentTaskRuns,
  TASK_RUNS_KEY,
} from './model/use-task-runs';
export type { InfiniteTaskRunsOptions } from './model/use-task-runs';
export { useTaskTemplates } from './model/use-task-templates';
export type { TaskTemplate } from './model/use-task-templates';
export { useTaskTemplateDialog } from './model/use-task-template-dialog';
export { isScheduleAwaitingApproval } from './lib/is-schedule-awaiting-approval';
export { summarizeRecentRuns, type RecentRunsSummary } from './lib/summarize-recent-runs';

export { ScheduleFileProblem } from './ui/ScheduleFileProblem';
export { TaskParkReason } from './ui/TaskParkReason';
