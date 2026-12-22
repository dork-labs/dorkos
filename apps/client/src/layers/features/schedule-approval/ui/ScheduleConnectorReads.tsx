import type { Task, TaskConnectorRead } from '@dorkos/shared/types';
import { Button } from '@/layers/shared/ui';
import { useApproveTaskConnectorReads, useTaskConnectorReads } from '@/layers/entities/tasks';
import { connectorReadName, connectorReadNote } from '../lib/connector-read-copy';

/** What a failed approval says: a read that moved since, or any other failure. */
function approvalFailure(error: Error | null): string {
  const code = (error as (Error & { code?: unknown }) | null)?.code;
  return code === 'precondition_failed'
    ? 'A read changed. Check it again.'
    : 'Couldn’t approve these reads.';
}

/**
 * The reads from connected apps a schedule's file asks for (DOR-4832), each as DorkOS matched it
 * to the person's own account and the exact operation version, and one button that approves the
 * ones that can be. Every name here comes from DorkOS, never from the file.
 */
export function ScheduleConnectorReads({ task }: { task: Task }) {
  const requests = task.requestedConnectorReads ?? [];
  const asks = requests.length > 0;
  const { data, isError, isPending } = useTaskConnectorReads(task.id, requests);
  const approve = useApproveTaskConnectorReads();
  if (!asks) return null;
  const reads = data?.reads ?? [];
  const approvable = reads.filter(
    (read): read is TaskConnectorRead & { connectionId: string; operationRevisionId: string } =>
      (read.status === 'ready' || read.status === 'stale') &&
      read.connectionId !== undefined &&
      read.operationRevisionId !== undefined
  );
  return (
    <div data-slot="schedule-connector-reads" className="min-w-0 space-y-1 text-xs">
      <p className="font-medium">Reads from connected apps</p>
      {isError ? (
        <p className="text-muted-foreground">Couldn’t check these reads. Try again later.</p>
      ) : isPending ? (
        <p className="text-muted-foreground">Checking your accounts…</p>
      ) : (
        <ul className="space-y-1">
          {reads.map((read) => (
            <li key={read.request} data-status={read.status} className="break-words">
              <span>{connectorReadName(read)}</span>
              {read.connectionLabel && (
                <span className="text-muted-foreground"> · {read.connectionLabel}</span>
              )}
              <span className="text-muted-foreground block">{connectorReadNote(read)}</span>
            </li>
          ))}
        </ul>
      )}
      {task.permissionMode !== 'dontAsk' && (
        <p className="text-muted-foreground">Used only when runs are set to Never ask.</p>
      )}
      {approvable.length > 0 && (
        <Button
          variant="secondary"
          size="sm"
          className="min-h-11 w-full text-xs sm:w-auto"
          disabled={approve.isPending}
          onClick={() =>
            approve.mutate({
              taskId: task.id,
              reads: approvable.map((read) => ({
                request: read.request,
                connectionId: read.connectionId,
                operationRevisionId: read.operationRevisionId,
              })),
            })
          }
        >
          Approve {approvable.length === 1 ? 'this read' : `${approvable.length} reads`}
        </Button>
      )}
      {approve.isError && (
        <p role="alert" className="text-status-warning-fg">
          {approvalFailure(approve.error)}
        </p>
      )}
    </div>
  );
}
