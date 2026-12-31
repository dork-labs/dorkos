/**
 * The audit row for a chat a caller other than the person started or was
 * refused (DOR-3644). Messages themselves are conversation and stay out of the
 * log (`middleware/audit-request-fallback.ts`), but where an agent made a turn
 * run, and as whom, is an action: one row on the send that binds the chat, and
 * one on every refusal.
 *
 * Who acted comes from the caller's audit scope: the request's agent over
 * HTTP, the calling agent in session.
 *
 * This computer-side module names no audit store. On a Mac the space's boot
 * installs the audit log's writer ({@link setLaunchAuditWriter}) and every row
 * stays today's row. On a computer whose home is another, its entry (step W20)
 * installs {@link computerLaunchChanges}: each row becomes a `launch_change`
 * record of closed lists and ids, its paths only digests (Security's S7
 * ruling), on the chat's live run when it has one, and its home writes the row
 * in its own words. A row that could not be sent goes to the writer, which there
 * only logs it.
 *
 * @module services/session/launch/launch-audit
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  LAUNCH_CHANGE_ACTIONS,
  LAUNCH_CHANGE_FIELDS,
  LAUNCH_REFUSAL_CODES,
  type ComputerRecordOf,
  type LaunchChangeAction,
} from '@dorkos/shared/computer-records';
import type { AuditChange } from '@dorkos/shared/audit-schemas';
import {
  recordProducer,
  runRecordProducer,
  THIS_COMPUTER,
  type NoticeWarn,
} from '../../core/record-producer/record-producer.js';
import type { LaunchPlace, LaunchPlaceRefusal } from './launch-caller.js';

/** The action every launch row is recorded under. */
export const SESSION_LAUNCH_ACTION = 'session.launch';

/** Which rule refused a launch: the closed list its home reads, so one missing from it does not compile. */
type LaunchRefusalCode = (typeof LAUNCH_REFUSAL_CODES)[number];

/** One launch row, as this module hands it to its writer: plain data, no audit store named. */
export interface LaunchAuditRow {
  action: LaunchChangeAction;
  operation: 'execute';
  target: { type: 'session'; id: string; name?: string };
  outcome: 'ok' | 'refused';
  error?: LaunchRefusalCode;
  change?: AuditChange[];
  summary: string;
}

/** The space's audit log for launch rows; none until a Mac's boot installs it. */
let writer: ((row: LaunchAuditRow) => void) | undefined;

/**
 * Install the space's audit log for launch rows, or take it back. Until one is
 * installed no row is written, as before the log was set up.
 *
 * @param next - The writer, built on the space's audit trail.
 */
export function setLaunchAuditWriter(next: ((row: LaunchAuditRow) => void) | undefined): void {
  writer = next;
}

/** Whether a launch row has a writer. */
export function launchAuditWriterReady(): boolean {
  return writer !== undefined;
}

/** One launch row as its home reads it: closed lists and ids only. */
type LaunchChange = Pick<
  ComputerRecordOf<'launch_change'>,
  'action' | 'outcome' | 'refusal' | 'sessionRef' | 'change'
>;

/** What the reporter slot holds: the computer's half, or nothing on a Mac. */
type LaunchChangeReporter = (sessionId: string, change: LaunchChange) => boolean;

let reporter: LaunchChangeReporter | undefined;

/**
 * Install the computer's half for launch rows, or take it back with `undefined`.
 *
 * @param next - {@link computerLaunchChanges}'s reporter.
 */
export function setLaunchChangeReporter(next: LaunchChangeReporter | undefined): void {
  reporter = next;
}

/** Whether a launch row has a way to this computer’s home. */
export function launchChangeReporterReady(): boolean {
  return reporter !== undefined;
}

/**
 * An id as it is when it reads as one, else a digest: a path or a name never
 * leaves as text. The same rule as the relay's (`session-relay/relay-audit.ts`). 24 hex
 * characters: the audit log hides a run of 32 or more as a token (`redactSecretsInText`).
 */
function idOf(id: string): string {
  return /^[A-Za-z0-9._:-]{1,200}$/u.test(id)
    ? id
    : `sha256:${createHash('sha256').update(id).digest('hex').slice(0, 24)}`;
}

/**
 * A launch row as a `launch_change`: its action, outcome, rule and ids.
 *
 * @param row - Today's row.
 * @returns The change, or `undefined` for an action or rule outside the closed lists.
 */
function launchChangeOf(row: LaunchAuditRow): LaunchChange | undefined {
  const action = LAUNCH_CHANGE_ACTIONS.find((name) => name === row.action);
  if (!action) return undefined;
  const refusal = LAUNCH_REFUSAL_CODES.find((code) => code === row.error);
  if ((row.outcome === 'refused') !== (refusal !== undefined)) return undefined;
  const change = (row.change ?? []).flatMap((one) => {
    const field = LAUNCH_CHANGE_FIELDS.find((name) => name === one.field);
    return field && typeof one.after === 'string' ? [{ field, after: idOf(one.after) }] : [];
  });
  return {
    action,
    outcome: row.outcome,
    ...(refusal ? { refusal } : {}),
    sessionRef: idOf(row.target.id),
    change,
  };
}

/** Write one row: home as a record when the computer's half sends it, else to the writer. */
function write(sessionId: string, row: LaunchAuditRow): void {
  const change = reporter ? launchChangeOf(row) : undefined;
  if (change && reporter?.(sessionId, change)) return;
  writer?.(row);
}

/** The launch rows' producer, declared as this module loads so boot's check sees it (R4). */
const LAUNCH_CHANGES = 'launch-changes';
recordProducer(LAUNCH_CHANGES, ['launch_change']);

/**
 * The computer's half of the launch slot, for its entry to install (W20): each
 * row as a `launch_change` on the chat's live run, its actor the run's own, as
 * a claim its home checks. With no live run, or one that cannot be read, the
 * computer's own record with no run or chat, which its home writes as DorkOS's.
 *
 * @param warn - Where a row that cannot be sent is said.
 * @param now - The computer's clock.
 * @returns The reporter {@link setLaunchChangeReporter} takes.
 */
export function computerLaunchChanges(warn: NoticeWarn, now?: () => number): LaunchChangeReporter {
  const report = runRecordProducer(LAUNCH_CHANGES, ['launch_change'], warn, now, {
    unreadable: 'runless',
  });
  return (sessionId, change) =>
    report(
      sessionId,
      ({ runId, actor, at }) => ({
        kind: 'launch_change',
        actor,
        at,
        runId,
        chatId: sessionId,
        ...change,
      }),
      (at) => ({ kind: 'launch_change', actor: THIS_COMPUTER, at, ...change })
    );
}

/**
 * Record a launch (or a fork, or a queued message's edit) the place rule
 * refused, with who asked and the place they asked for. Where it came in (the
 * surface) is the caller's audit scope's to say, as on every row.
 *
 * @param sessionId - The chat it was for.
 * @param refusal - Which rule refused it.
 * @param launchedBy - Who asked, as the binding would have recorded it.
 * @param place - The folder, the named agent and the chat's agent it asked for.
 * @param action - What was refused; a launch unless said otherwise.
 */
export function auditRefusedLaunch(
  sessionId: string,
  refusal: LaunchPlaceRefusal,
  launchedBy: string | undefined,
  place: LaunchPlace = {},
  action: LaunchChangeAction = SESSION_LAUNCH_ACTION
): void {
  const change = [
    ...(launchedBy ? [{ field: 'launchedBy', after: launchedBy }] : []),
    ...(place.cwd !== undefined ? [{ field: 'cwd', after: place.cwd }] : []),
    ...(place.agentPath !== undefined ? [{ field: 'agentPath', after: place.agentPath }] : []),
    ...(place.chatAgent ? [{ field: 'chatAgent', after: place.chatAgent }] : []),
  ];
  write(sessionId, {
    action,
    operation: 'execute',
    target: { type: 'session', id: sessionId },
    outcome: 'refused',
    error: refusal.code,
    ...(change.length > 0 ? { change } : {}),
    summary: `Refused: ${refusal.message}`,
  });
}

/**
 * Record a chat this send bound for a caller other than the person.
 *
 * @param sessionId - The chat.
 * @param cwd - Where its turn stands.
 * @param launchedBy - Who chose that.
 */
export function auditLaunched(sessionId: string, cwd: string, launchedBy: string): void {
  write(sessionId, {
    action: SESSION_LAUNCH_ACTION,
    operation: 'execute',
    target: { type: 'session', id: sessionId, name: path.basename(cwd) },
    outcome: 'ok',
    change: [
      { field: 'launchedBy', after: launchedBy },
      { field: 'cwd', after: cwd },
    ],
    summary: `Started a chat in ${cwd}`,
  });
}
