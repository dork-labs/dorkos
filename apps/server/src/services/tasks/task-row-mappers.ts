/**
 * Drizzle rows to the domain objects the rest of DorkOS passes around.
 *
 * Lifted out of `task-store.ts` (DOR-1482) so the store file stays about
 * PERSISTENCE — what is written, when, and under what guard — rather than also
 * carrying the row-to-object shape. Nothing here reads or writes the database.
 *
 * @module services/tasks/task-row-mappers
 */
import { readRefusedToolsColumn } from './history/run-cap-column.js';
import type { pulseSchedules, pulseRuns } from '@dorkos/db';
import type {
  Task,
  TaskApprover,
  TaskRun,
  TaskRunOutcome,
  TaskRunStatus,
  TaskRunTrigger,
} from '@dorkos/shared/types';
import {
  EffortLevelSchema,
  PermissionModeSchema,
  TaskApproverSchema,
  TaskPermissionRulesSchema,
  TaskRunAccountMoveSchema,
} from '@dorkos/shared/schemas';
import { effectiveContentKey, effectiveTiming, effectiveWork } from './timing/effective-timing.js';
import {
  isQuietHold,
  parseContentKey,
  parseFollowedAgentChanges,
  type IncomingTaskContent,
} from './schedule-permission-clamp.js';
import { parseOriginMarks } from './approvals/marked-schedules.js';
import { withAgentModeRecord } from './agent-mode/agent-mode-record-field.js';
import { fileCapNextOf } from './agent-mode/file-cap/file-cap-rule.js';
import { taskReadsOutsideText } from '../core/turn-power/declared-readers.js';
import {
  readApprovedConnectorReads,
  readRequestedConnectorReads,
} from './connector-reads/connector-read-columns.js';

/** A schedule's connector reads (DOR-4832), present only when its file asks for some or a person approved some. */
function connectorReadsOf(
  row: typeof pulseSchedules.$inferSelect
): Pick<Task, 'requestedConnectorReads' | 'approvedConnectorReads'> {
  const requested = readRequestedConnectorReads(row.requestedConnectorReads);
  const approved = readApprovedConnectorReads(row.approvedConnectorReads);
  return {
    ...(requested.length > 0 ? { requestedConnectorReads: requested } : {}),
    ...(approved.length > 0 ? { approvedConnectorReads: approved } : {}),
  };
}

/** The parts of the approved work, in the order the card lists them. */
const WORK_FIELDS = [
  'prompt',
  'cron',
  'timezone',
  'name',
  'runtime',
  'model',
  'effort',
  'maxRuntime',
  'sticky',
  'account',
] as const satisfies readonly (keyof IncomingTaskContent)[];

/**
 * What changed since a waiting schedule was last approved (DOR-2323): each part
 * of the work that differs between the approval a park withdrew and what would
 * run now. Nothing for a schedule that is not waiting, or has no withdrawn
 * approval this build can read.
 */
function approvalChangesOf(row: typeof pulseSchedules.$inferSelect): Task['approvalChanges'] {
  if (row.status !== 'pending_approval') return [];
  // The agent's own runtime, model or effort, changed outside DorkOS, for a
  // schedule that follows it (DOR-2337). The schedule's key cannot show these:
  // it records "follow the agent" on both sides.
  const agentChanges = parseFollowedAgentChanges(row.followedAgentChanges).map((change) => ({
    ...change,
    via: 'agent' as const,
  }));
  const approved =
    row.previousApprovalKey === null ? null : parseContentKey(row.previousApprovalKey);
  if (!approved) return agentChanges;
  const now = effectiveWork(row);
  const ownChanges = WORK_FIELDS.filter((field) => approved[field] !== now[field]).map((field) =>
    // The instructions are not quoted: the card says they changed and shows
    // the new ones in full, and the old ones need not travel with every task.
    field === 'prompt'
      ? { field, from: null, to: null, via: 'schedule' as const }
      : { field, from: approved[field], to: now[field], via: 'schedule' as const }
  );
  return [...ownChanges, ...agentChanges];
}

/**
 * Read a stored effort rung, or `null` for one this build cannot read.
 *
 * `pulse_schedules.effort` is free-form TEXT filled from a SKILL.md, so it can
 * hold a rung a later release removed from the ladder or anything a person typed
 * by hand. Dropping it here — once — is what keeps an unmappable string from
 * reaching a runtime adapter as an `EffortLevel` it then silently ignores.
 *
 * @param stored - The column's value.
 */
function readEffort(stored: string | null): Task['effort'] {
  if (stored == null) return null;
  const parsed = EffortLevelSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

/** Read an approval actor from its JSON column, failing closed on malformed data. */
function readApprover(stored: string | null): TaskApprover | null {
  if (stored === null) return null;
  try {
    const parsed = TaskApproverSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Read task permission rules from JSON, failing closed on malformed data. */
function readPermissionRules(stored: string | null): string[] | null {
  if (stored === null) return null;
  try {
    const parsed = TaskPermissionRulesSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Convert a Drizzle schedule row to a Task object.
 *
 * `proposedByName` and `nextRuns` are left at their empty values here on
 * purpose. Both are resolved when a task is READ by something that can answer
 * them — the name from the agent-identity service (async, and the store is a
 * synchronous data layer), the run times from the scheduler — so the store
 * never caches an answer that can go stale between a write and a read.
 *
 * `cron` and `timezone` are the timing that RUNS — a person's own for a
 * package's schedule, else the file's (DOR-2302) — resolved here once, so the
 * scheduler, the registrar, the preview and every API reader get the right one
 * without each knowing there are two. The file's own values ride beside them
 * as `defaultCron`/`defaultTimezone`.
 */
export function mapTaskRow(row: typeof pulseSchedules.$inferSelect): Task {
  const timing = effectiveTiming(row);
  return {
    id: row.id,
    name: row.name,
    displayName: row.displayName ?? null,
    description: row.description ?? null,
    prompt: row.prompt,
    cron: timing.cron,
    timezone: timing.timezone,
    defaultCron: row.cron,
    defaultTimezone: row.timezone,
    timingOverridden: row.cronOverride !== null || row.timezoneOverride !== null,
    // `unknown` is the sync's own bookkeeping for a row older than the column,
    // not something to show anyone.
    packageOwned: row.packageOwned === 'unknown' ? null : (row.packageOwned ?? null),
    projectOnly: row.projectOnly,
    offersTurnOn: row.offersTurnOn,
    approvalChanges: approvalChangesOf(row),
    // Declined only while what would run is what was declined (DOR-2097): a
    // package update that changes the schedule asks again.
    declined:
      row.declinedContentKey !== null && row.declinedContentKey === effectiveContentKey(row),
    agentId: row.agentId ?? null,
    enabled: row.enabled,
    sticky: row.sticky,
    // From DorkOS's own record, never a column: only a person clears it (DOR-3969).
    ...(taskReadsOutsideText(row.id) ? { readsOutsideText: true } : {}),
    maxRuntime: row.maxRuntime,
    permissionMode: row.permissionMode,
    requestedPermissionMode:
      PermissionModeSchema.safeParse(row.requestedPermissionMode).data ?? null,
    requestedAllow: readPermissionRules(row.requestedAllow),
    approvedAllow: readPermissionRules(row.approvedAllow),
    ...connectorReadsOf(row),
    runtime: row.runtime ?? null,
    model: row.model ?? null,
    // The one column parsed rather than cast, for the reason `rowToSettings`
    // (`core/runtime-registry.ts`) parses the session one: this is free-form
    // TEXT, so what comes back is whatever a SKILL.md put there — including a
    // rung a later release dropped. An unreadable value means "no preference",
    // which is what NULL already means, so it is dropped here rather than
    // travelling as an `EffortLevel` into an adapter that cannot map it.
    effort: readEffort(row.effort),
    account: row.account ?? null,
    ...(row.accountPinned ? { accountPinned: true } : {}),
    runOnce: row.runOnce,
    ranOnceAt: row.ranOnceAt ?? null,
    status: row.status as Task['status'],
    approvedAt: row.approvedAt,
    approvedBy: readApprover(row.approvedBy),
    approvedVia: row.approvedVia,
    filePath: row.filePath,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    reason: row.reason ?? null,
    proposedBySessionId: row.proposedBySessionId ?? null,
    proposedByAgentPath: row.proposedByAgentPath ?? null,
    proposedByName: null,
    origin: row.origin ?? null,
    reasonSource: row.reasonSource ?? null,
    originMarks: parseOriginMarks(row.originMarks),
    ...(row.flaggedOrigin === true ? { flaggedOrigin: true } : {}),
    // What an agent last armed here, when one did (DOR-3703).
    ...withAgentModeRecord(row.agentModeRecord),
    // Whether its next run is capped until a person approves its file (DOR-3703, M4).
    ...fileCapNextOf(row),
    quietHold: isQuietHold(row),
    nextRun: null,
    nextRuns: [],
  } as Task;
}

/** The run's refused tools and, on a capped run, its cap and the file that set it. */
function runCapFields(
  raw: string | null
): Pick<TaskRun, 'refusedTools' | 'cappedAt' | 'cappedFile' | 'startedOver'> {
  const column = readRefusedToolsColumn(raw);
  // Ran capped at Don't ask for a changed SKILL file (DOR-3703, M4; DOR-5060).
  return {
    refusedTools: column.tools,
    ...(column.cappedAt ? { cappedAt: 'dontAsk' as const } : {}),
    ...(column.cappedAt && column.file ? { cappedFile: column.file } : {}),
    ...(column.startedOver ? { startedOver: true as const } : {}),
  };
}

/** Convert a Drizzle run row to a TaskRun object. */
export function mapRunRow(row: typeof pulseRuns.$inferSelect): TaskRun {
  return {
    id: row.id,
    scheduleId: row.scheduleId,
    status: row.status as TaskRunStatus,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    durationMs: row.durationMs,
    outputSummary: row.output,
    error: row.error,
    sessionId: row.sessionId,
    trigger: row.trigger as TaskRunTrigger,
    resolvedRuntime: row.resolvedRuntime ?? null,
    resolvedModel: row.resolvedModel ?? null,
    ...runCapFields(row.refusedTools),
    outcome: (row.outcome as TaskRunOutcome | null) ?? null,
    scheduledFor: row.scheduledFor ?? null,
    missedTicks: row.missedTicks ?? null,
    ...accountMoveOf(row.accountMove),
    createdAt: row.createdAt,
  };
}

/** The run's account move (DOR-5097), when the column holds one this build can read. */
function accountMoveOf(raw: string | null): Pick<TaskRun, 'accountMove'> {
  if (raw === null) return {};
  try {
    const parsed = TaskRunAccountMoveSchema.safeParse(JSON.parse(raw));
    return parsed.success ? { accountMove: parsed.data } : {};
  } catch {
    return {};
  }
}
