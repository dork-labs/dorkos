/**
 * The Schedules row's line saying why a schedule is not running as written.
 *
 * Lifted out of `TaskRow.tsx`, which is over the size a person can hold in
 * their head, and kept beside `ScheduleFileProblem`. Two sources: a file complaint DorkOS wrote when it parked the
 * schedule, and a cron over the length cap, which shows even on a parked file
 * row that is switched off and so draws no approval card.
 *
 * @module entities/tasks/ui/TaskParkReason
 */
import { hasMisplacedSchedulePermissions } from '@dorkos/shared/schedule-file-problems';
import type { Task } from '@dorkos/shared/types';
import { isScheduleAwaitingApproval } from '../lib/is-schedule-awaiting-approval';
import { scheduleTooLongNote } from '../lib/schedule-too-long';
import { ScheduleFileProblem } from './ScheduleFileProblem';

/** Why this schedule is parked or cannot run, or nothing when neither applies. */
export function TaskParkReason({ task }: { task: Task }) {
  const tooLong = scheduleTooLongNote(task);
  // File complaints are server-authored; an agent's case belongs on its card.
  const parked =
    isScheduleAwaitingApproval(task) &&
    (task.origin === 'file' || task.reasonSource === 'dorkos') &&
    task.reason;
  if (!tooLong && !parked) return null;
  return (
    <div data-slot="task-park-reason" className="text-muted-foreground min-w-0 text-xs break-words">
      {tooLong ?? (hasMisplacedSchedulePermissions(task) ? <ScheduleFileProblem /> : task.reason)}
    </div>
  );
}
