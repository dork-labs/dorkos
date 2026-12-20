import {
  CheckCircle2,
  ChevronRight,
  Clock,
  Lock,
  MinusCircle,
  Play,
  SkipForward,
  XCircle,
} from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useInfiniteTaskRuns, useCancelTaskRun } from '@/layers/entities/tasks';
import { useSessionId, useDirectoryState } from '@/layers/entities/session';
import { RuntimeIdentity, usePermissionModeLabel } from '@/layers/entities/runtime';
import { cn, formatRelativeTime } from '@/layers/shared/lib';
import { listRefusedTools, readableToolName } from '@dorkos/shared/run-refusals';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
} from '@/layers/shared/ui';
import type { TaskRun, TaskRunStatus } from '@dorkos/shared/types';
import { missedRunsLine, runLateness } from '../lib/run-lateness';
import { runAccountMoveLine } from '../lib/run-account-move';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDuration(ms: number | null): string {
  if (ms === null) return '-';
  if (ms < 1000) return '< 1s';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${minutes}m ${remainingSeconds}s`;
}

/** Truncate a multi-line string to its first line, clipped at maxLen chars. */
function firstLine(text: string, maxLen = 80): string {
  const line = text.split('\n')[0] ?? '';
  return line.length > maxLen ? `${line.slice(0, maxLen)}…` : line;
}

/** Format an ISO date string as "Feb 10, 2:45 PM". */
function formatAbsoluteTime(isoString: string): string {
  const date = new Date(isoString);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function StatusIcon({ status }: { status: TaskRun['status'] }) {
  switch (status) {
    case 'running':
      return (
        <span title="Running" aria-label="Running">
          <Spinner size="xs" className="text-status-info" />
        </span>
      );
    case 'completed':
      return (
        // Healthy is the quiet default, not a colour: failing is the only
        // coloured state (DOR-3123, spec `schedules-failing` §1.1).
        <span title="Completed" aria-label="Completed">
          <CheckCircle2 className="text-foreground size-3.5" />
        </span>
      );
    case 'failed':
      return (
        <span title="Didn’t finish" aria-label="Didn’t finish">
          <XCircle className="text-destructive size-3.5" />
        </span>
      );
    case 'cancelled':
      return (
        <span title="Cancelled" aria-label="Cancelled">
          <MinusCircle className="text-muted-foreground size-3.5" />
        </span>
      );
    case 'skipped':
      // Not a failure and not a cancellation: the occurrence was recorded and
      // not run — DorkOS was at its limit, the task's previous run was still
      // going, or the computer was asleep until too late (DOR-2718). The row's
      // own line says which, so the icon does not guess.
      return (
        <span title="Skipped" aria-label="Skipped">
          <SkipForward className="text-muted-foreground size-3.5" />
        </span>
      );
    case 'needs_attention':
      // The run happened and lost a tool: it was turned down because nobody was
      // there to approve it (DOR-3123). The failing tone, because from the
      // person's side a run that did not do its job has failed them; a padlock
      // rather than a cross, because the fix is a permission rather than a
      // debugging session.
      return (
        <span title="Needs attention: a tool was refused" aria-label="Needs attention">
          <Lock className="text-destructive size-3.5" />
        </span>
      );
    default:
      return null;
  }
}

/**
 * What started a run, in the person's words.
 *
 * The wire values (`scheduled`/`manual`/`agent`) used to render raw under a
 * column headed "Trigger", which is the system's word for the question and
 * nobody else's. The column now asks "started by", so each value answers it
 * (DOR-1754).
 */
const TRIGGER_LABEL: Record<TaskRun['trigger'], string> = {
  scheduled: 'Schedule',
  manual: 'You',
  agent: 'Agent',
};

/** TriggerIcon renders a Clock for scheduled runs and a Play for manual runs. */
function TriggerIcon({ trigger }: { trigger: TaskRun['trigger'] }) {
  if (trigger === 'scheduled') {
    return (
      <Clock className="text-muted-foreground/70 mr-1 inline size-3 shrink-0" aria-hidden="true" />
    );
  }
  if (trigger === 'manual') {
    return (
      <Play className="text-muted-foreground/70 mr-1 inline size-3 shrink-0" aria-hidden="true" />
    );
  }
  return null;
}

/**
 * RunTimestamp shows relative time for runs < 7 days old and absolute time
 * for older runs, with a hover tooltip showing the opposite format.
 */
function RunTimestamp({ date }: { date: string }) {
  const now = new Date();
  const parsed = new Date(date);
  const sevenDaysAgo = new Date(now);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const isRecent = parsed >= sevenDaysAgo;
  const displayText = isRecent ? formatRelativeTime(date) : formatAbsoluteTime(date);
  const titleText = isRecent ? formatAbsoluteTime(date) : formatRelativeTime(date);

  return (
    <time dateTime={date} title={titleText}>
      {displayText}
    </time>
  );
}

/** RunRowSkeleton provides a loading placeholder matching the 5-column grid. */
function RunRowSkeleton() {
  return (
    <div className="grid grid-cols-[20px_56px_1fr_64px_72px_20px] items-center gap-2 rounded-md px-2 py-2 sm:grid-cols-[20px_72px_1fr_64px_72px_20px]">
      <Skeleton className="size-3.5 rounded-full" />
      <Skeleton className="h-3 w-10" />
      <Skeleton className="h-3 w-24" />
      <Skeleton className="h-3 w-8" />
      <span />
      <span />
    </div>
  );
}

interface RunRowProps {
  run: TaskRun;
  onNavigate: (sessionId: string) => void;
  onCancel: (id: string) => void;
  isCancelling: boolean;
}

/**
 * Single run row rendered as a CSS grid.
 *
 * The outer element is a plain div. When the run has a sessionId, an invisible
 * full-coverage anchor-style overlay div handles the click so that the Cancel
 * button (a real <button>) sits outside the clickable region and avoids the
 * invalid nested-button HTML constraint.
 */
function RunRow({ run, onNavigate, onCancel, isCancelling }: RunRowProps) {
  const isClickable = !!run.sessionId;
  // What the agent itself said, with the refusal sentence taken off the front
  // for a run that needs attention. `withRefusedAsks` puts that sentence FIRST
  // in every summary, and such a row already carries it in its own line below —
  // so rendering both printed the same sentence twice (DOR-2101 review). A run
  // that said nothing else shows nothing here.
  const summaryLine =
    run.status === 'needs_attention'
      ? agentWordsAfterRefusal(run.outputSummary)
      : run.outputSummary;

  function handleRowClick() {
    if (run.sessionId) onNavigate(run.sessionId);
  }

  function handleCancel(e: React.MouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    onCancel(run.id);
  }

  const startedLabel = run.startedAt ? formatAbsoluteTime(run.startedAt) : 'unknown time';
  const lateness = runLateness(run);
  const missedLine = missedRunsLine(run);
  const accountLine = runAccountMoveLine(run);

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- role/tabIndex/onKeyDown are conditionally set based on isClickable
    <div
      role={isClickable ? 'button' : undefined}
      tabIndex={isClickable ? 0 : undefined}
      aria-label={isClickable ? `View ${run.status} run from ${startedLabel}` : undefined}
      onClick={isClickable ? handleRowClick : undefined}
      onKeyDown={
        isClickable
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleRowClick();
              }
            }
          : undefined
      }
      className={cn(
        // A phone stacks each run: when and how long first, the full status under it;
        // the trigger is its icon alone. From `sm`, the columns.
        'grid grid-cols-[20px_20px_minmax(0,1fr)_auto_20px] items-start gap-2 sm:items-center',
        'sm:grid-cols-[20px_72px_1fr_64px_72px_20px]',
        'rounded-md border border-transparent px-2 py-2 text-xs transition-colors',
        isClickable && [
          'hover:bg-muted/50 hover:border-border cursor-pointer',
          'focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:outline-none',
        ],
        (run.status === 'failed' || run.status === 'needs_attention') && 'bg-destructive/5'
      )}
    >
      <StatusIcon status={run.status} />

      <span className="text-muted-foreground truncate">
        <TriggerIcon trigger={run.trigger} />
        <span className="sr-only sm:not-sr-only">{TRIGGER_LABEL[run.trigger]}</span>
      </span>

      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="text-foreground shrink-0">
            {run.startedAt ? <RunTimestamp date={run.startedAt} /> : '-'}
            {run.status !== 'skipped' && (
              <span className="sm:hidden"> · {formatDuration(run.durationMs)}</span>
            )}
          </span>
          {/* The occurrence it stood for, against when it actually started: a
              computer asleep at 09:00 runs the 09:00 occurrence when it wakes,
              and the row says so rather than passing it off as on time
              (DOR-2718). */}
          {lateness && (
            <span className="text-muted-foreground text-2xs shrink-0">Ran {lateness} late</span>
          )}
          {/* What this run ACTUALLY ran on, stamped when it was dispatched —
              not what the task says today. Move a task to another runtime next
              week and its old runs still report the truth about themselves
              (DOR-1615, DOR-1347). Absent on every run recorded before the
              columns existed, and then this says nothing rather than guessing. */}
          {run.resolvedRuntime && (
            <RuntimeIdentity
              runtime={run.resolvedRuntime}
              model={run.resolvedModel}
              iconClassName="size-3"
              className="text-muted-foreground/70 text-2xs min-w-0"
            />
          )}
        </span>
        {/* The agent's own words sit ABOVE the refusal line, and that order is
            deliberate: what it managed to say is the more useful of the two to
            a person scanning history, and the amber line below is the standing
            explanation rather than the headline. */}
        {summaryLine && (
          <span className="text-muted-foreground truncate" title={summaryLine}>
            {firstLine(summaryLine)}
          </span>
        )}
        {/* Three runs carry a line of explanation, and they read differently. A
            failure is the task's own, in the failure red. A skipped run is
            DorkOS saying why it did not start this one — too busy, or the
            computer was asleep until too late — not the task's fault, so muted,
            and this row is the only place a person ever learns the occurrence
            was passed over (DOR-1482, DOR-2718). A run that needs attention
            counts and names the tools it was denied, in the failure red
            (DOR-3123). */}
        {(run.status === 'failed' || run.status === 'skipped') && run.error && (
          <span
            className={cn(
              'break-words sm:truncate',
              run.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'
            )}
            title={run.error}
          >
            {firstLine(run.error)}
          </span>
        )}
        {/* A run capped for a changed SKILL file says so, and what the cap
            refused, so it never reads as a plain success (DOR-3703, M4). */}
        {run.cappedAt ? (
          <RunCapLine run={run} />
        ) : (
          run.status === 'needs_attention' && <RefusedToolsLine run={run} />
        )}
        {/* Croner fires one late run on wake and none for the occurrences
            before it; this is the only record that they came round (DOR-2718). */}
        {missedLine && (
          <span className="text-muted-foreground truncate" title={missedLine}>
            {missedLine}
          </span>
        )}
        {/* Its own account was out or signed out, so it ran on another (DOR-5097). */}
        {accountLine && (
          <span
            data-slot="run-account-move"
            className="text-muted-foreground break-words sm:truncate"
            title={accountLine}
          >
            {accountLine}
          </span>
        )}
      </span>

      {/* No duration for a run that never started — a "< 1s" against a skipped
          row reads as if it ran and finished instantly. */}
      <span className="text-muted-foreground hidden sm:block">
        {run.status === 'skipped' ? '' : formatDuration(run.durationMs)}
      </span>

      <span>
        {run.status === 'running' && (
          <button
            type="button"
            disabled={isCancelling}
            onClick={handleCancel}
            className={cn(
              'inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium',
              'text-muted-foreground transition-colors',
              'hover:bg-accent hover:text-accent-foreground',
              'focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none',
              'disabled:pointer-events-none disabled:opacity-50'
            )}
          >
            Stop
          </button>
        )}
      </span>

      <span className="flex items-center justify-end">
        {isClickable && (
          <ChevronRight className="text-muted-foreground/50 size-3.5" aria-hidden="true" />
        )}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Public component
// ---------------------------------------------------------------------------

interface Props {
  scheduleId: string;
  scheduleCwd: string | null;
}

const LIMIT = 20;

/** Run history list for a Tasks schedule with status filtering and pagination. */
export function TaskRunHistoryPanel({ scheduleId, scheduleCwd }: Props) {
  const [statusFilter, setStatusFilter] = useState<TaskRunStatus | 'all'>('all');

  const status = statusFilter === 'all' ? undefined : statusFilter;
  // Every loaded page stays live (see `useInfiniteTaskRuns`): a run that finishes
  // while you are three pages down updates in place rather than spinning forever.
  // The filter is part of the query key, so changing it starts a fresh list at
  // page one without this component tracking a cursor at all.
  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useInfiniteTaskRuns({
      scheduleId,
      status,
      limit: LIMIT,
    });
  const cancelTaskRun = useCancelTaskRun();
  const [, setActiveSession] = useSessionId();
  const [selectedCwd, setSelectedCwd] = useDirectoryState();

  const allRuns = useMemo<TaskRun[]>(() => data?.pages.flatMap((page) => page.runs) ?? [], [data]);

  const handleLoadMore = useCallback(() => {
    void fetchNextPage();
  }, [fetchNextPage]);

  const handleFilterChange = useCallback((value: string) => {
    setStatusFilter(value as TaskRunStatus | 'all');
  }, []);

  const handleNavigateToRun = useCallback(
    (sessionId: string) => {
      if (scheduleCwd && scheduleCwd !== selectedCwd) {
        setSelectedCwd(scheduleCwd, { preserveSession: true });
      }
      setActiveSession(sessionId);
    },
    [scheduleCwd, selectedCwd, setSelectedCwd, setActiveSession]
  );

  if (isLoading && allRuns.length === 0) {
    return (
      <div className="space-y-0.5" aria-label="Loading runs…">
        <RunRowSkeleton />
        <RunRowSkeleton />
        <RunRowSkeleton />
      </div>
    );
  }

  // Before the empty state, never after it: a history we could not read is not
  // a history with nothing in it, and "No runs yet" for a failed fetch is the
  // panel inventing an answer it does not have.
  if (isError && allRuns.length === 0) {
    return (
      <div className="space-y-2">
        <StatusFilterSelect value={statusFilter} onChange={handleFilterChange} />
        <div className="py-4 text-center">
          <p className="text-muted-foreground text-xs">Couldn’t load this run history.</p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="text-muted-foreground hover:text-foreground mt-1 text-xs underline-offset-4 hover:underline"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (allRuns.length === 0 && !isLoading) {
    return (
      <div className="space-y-2">
        <StatusFilterSelect value={statusFilter} onChange={handleFilterChange} />
        <p className="text-muted-foreground py-4 text-center text-xs">
          {statusFilter === 'all' ? 'No runs yet' : 'No runs match this filter'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-0.5">
      <StatusFilterSelect value={statusFilter} onChange={handleFilterChange} />
      {/* Column headers — desktop only */}
      <div className="sm:text-muted-foreground hidden sm:grid sm:grid-cols-[20px_72px_1fr_64px_72px_20px] sm:gap-2 sm:px-2 sm:pb-1 sm:text-xs sm:font-medium">
        <span />
        <span>Started by</span>
        <span>When</span>
        <span>Duration</span>
        <span />
        <span />
      </div>
      {allRuns.map((run) => (
        <RunRow
          key={run.id}
          run={run}
          onNavigate={handleNavigateToRun}
          onCancel={(id) =>
            cancelTaskRun.mutate(id, {
              // Bare, not `.success` — both outcomes are a neutral status
              // report ("already done" / "in progress"), not a confirmation
              // that the click itself succeeded.
              onSuccess: (result) =>
                toast(
                  result.state === 'already_finished'
                    ? 'That run had already finished'
                    : 'Stopping the run'
                ),
              // No local onError: the shared mutation toast
              // (`useCancelTaskRun`'s `meta.errorLabel`) reports a failure —
              // this used to show its own on top of it.
            })
          }
          isCancelling={cancelTaskRun.isPending}
        />
      ))}
      {hasNextPage && (
        <button
          type="button"
          onClick={handleLoadMore}
          disabled={isFetchingNextPage}
          className="text-muted-foreground hover:bg-muted/50 hover:text-foreground mt-1 w-full rounded-md py-1.5 text-xs transition-colors disabled:opacity-50"
        >
          {isFetchingNextPage ? 'Loading…' : 'Load more'}
        </button>
      )}
    </div>
  );
}

/**
 * The agent's own words from a summary whose first line is the refusal
 * sentence.
 *
 * `withRefusedAsks` (`@dorkos/shared/run-refusals`) leads every refused run's
 * summary with that sentence, and a needs-attention row renders it separately, so the
 * row's general-purpose summary line must drop it or say it twice. Returns
 * `null` when the refusal sentence was the whole summary, which is the
 * ordinary case for a run that got nothing done.
 *
 * @param summary - The stored output summary, if any.
 */
function agentWordsAfterRefusal(summary: string | null): string | null {
  if (!summary) return null;
  const rest = summary.split('\n').slice(1).join('\n').trim();
  return rest.length > 0 ? rest : null;
}

/**
 * What a run that needs attention was refused, on the run's own row: how many
 * tools, and which (DOR-3123, DOR-3132).
 *
 * Reads the tools off the run itself rather than sending the person to the
 * activity feed to piece it together — the row is where they are already
 * looking. Falls back to the stored explanation line for a run recorded before
 * the tools were kept (its `refusedTools` is null), and to a plain sentence
 * when neither is there, so the row never explains such a run with silence.
 */
function RefusedToolsLine({ run }: { run: TaskRun }) {
  // The SAME list formatter the summary sentence is built from, so the row and
  // the summary above it cannot name different tools: it caps at five and ends
  // "and N more" (DOR-2101 review).
  const tools = [...new Set((run.refusedTools ?? []).map(readableToolName))];
  const named = listRefusedTools(tools);
  const line =
    named !== null
      ? `Refused: ${tools.length} ${tools.length === 1 && tools[0] === 'Bash' ? 'Bash command' : `tool${tools.length === 1 ? '' : 's'}: ${named.list}`}.`
      : (run.error ?? 'Refused: a tool.');

  return (
    <span
      data-slot="run-refused-tools"
      className="text-destructive break-words sm:truncate"
      title={line}
    >
      {firstLine(line)}
    </span>
  );
}

/**
 * What a run capped at Don't ask says on its row (DOR-3703, M4): that it ran
 * capped, because its SKILL file changed outside the task tools, and which
 * steps the cap refused.
 */
function RunCapLine({ run }: { run: TaskRun }) {
  // Named as the runtime's mode picker names it, like every other surface.
  const capLabel = usePermissionModeLabel(run.resolvedRuntime)(run.cappedAt ?? 'dontAsk');
  const tools = [...new Set((run.refusedTools ?? []).map(readableToolName))];
  const named = listRefusedTools(tools);
  const line = named
    ? `Capped at ${capLabel}. Refused: ${named.list}.`
    : `Capped at ${capLabel}. Nothing was refused.`;
  return (
    // Wraps on a narrow screen rather than cutting the cap and its refusals off;
    // from `sm` the row has room, and it stays on one tidy line.
    <span
      data-slot="run-capped"
      className="text-status-warning-fg break-words sm:truncate"
      title={`${line} Its file changed outside the task tools.`}
    >
      {line}
    </span>
  );
}

/** Compact status filter dropdown. */
function StatusFilterSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="mb-1 flex items-center gap-2">
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger density="compact" className="h-7 w-[130px] text-xs md:h-7">
          <SelectValue placeholder="Filter status" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All</SelectItem>
          <SelectItem value="running">Running</SelectItem>
          <SelectItem value="completed">Completed</SelectItem>
          <SelectItem value="failed">Didn’t finish</SelectItem>
          <SelectItem value="needs_attention">Needs attention</SelectItem>
          <SelectItem value="cancelled">Cancelled</SelectItem>
          <SelectItem value="skipped">Skipped</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}
