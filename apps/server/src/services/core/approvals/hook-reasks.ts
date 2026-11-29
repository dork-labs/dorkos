/** One-at-a-time, person-requested reviews; the previous denial stays in the audit log. */
import {
  alias,
  and,
  approvals,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  type Db,
  type SQL,
} from '@dorkos/db';
import type { SQLWrapper } from 'drizzle-orm';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import type { ApprovalBinding, ApprovalTicket } from './approval-service.js';
import type { ApprovalRequestInput } from './approval-request-input.js';
import type { ApprovalRow } from './approval-card.js';
import { storedHookRequest } from './approval-completeness.js';
import { recordHookRefusal } from './computer-asks/hook-decisions.js';

/** Why a declined row cannot start another review. */
export type HookReaskFailure = 'not_declined' | 'already_reasked' | 'unavailable';

/** Read the exact original request, without exposing it on the HTTP response. */
export function declinedHookRequest(db: Db, id: string) {
  const row = db.select().from(approvals).where(eq(approvals.id, id)).get();
  return row?.capabilityId === 'harness.project_hooks' && row.state === 'denied'
    ? storedHookRequest(row.packageRequest)
    : undefined;
}

/** Where a page of declined hooks stops: the decision's time, then the row's id. */
export type DeclinedHookKey = readonly [decidedAt: string, id: string];

const HOOKS = 'harness.project_hooks';

/** One field of a stored hook request, or NULL for a row whose request can't be read. */
function hookField(
  table: { packageRequest: SQLWrapper },
  field: 'projectPath' | 'packageName'
): SQL {
  const stored = table.packageRequest;
  return sql`CASE WHEN json_valid(${stored}) AND json_extract(${stored}, '$.kind') = 'hooks'
    THEN json_extract(${stored}, ${`$.request.${field}`}) END`;
}

/**
 * One page of the declined hook history, newest decision first, the higher id
 * first on a tie, cut in SQL (DOR-4982). Each package in each folder shows its
 * latest decline only, and none whose ask-again was granted: both are read in
 * the query, so a page is never short because of them and an older decline of
 * a package on an earlier page never comes back. Never returns token or
 * full-request fields.
 *
 * @param db - The approvals database.
 * @param toCard - Builds a row's card.
 * @param page - The last row of the page before, if any, and the page size.
 */
export function declinedHookPage(
  db: Db,
  toCard: (row: ApprovalRow) => PendingApproval,
  page: { after?: DeclinedHookKey; limit: number }
) {
  const newer = alias(approvals, 'newer');
  const answered = alias(approvals, 'answered');
  const declined = (table: { capabilityId: SQLWrapper; state: SQLWrapper }) =>
    and(eq(table.capabilityId, HOOKS), eq(table.state, 'denied'));
  const [at, id] = page.after ?? [];
  const rows = db
    .select()
    .from(approvals)
    .where(
      and(
        declined(approvals),
        at === undefined
          ? undefined
          : or(
              lt(approvals.decidedAt, at),
              and(eq(approvals.decidedAt, at), lt(approvals.id, id!))
            ),
        // A later decline of the same package in the same folder replaces this one.
        sql`NOT EXISTS ${db
          .select({ id: newer.id })
          .from(newer)
          .where(
            and(
              declined(newer),
              sql`${hookField(newer, 'projectPath')} = ${hookField(approvals, 'projectPath')}`,
              sql`${hookField(newer, 'packageName')} = ${hookField(approvals, 'packageName')}`,
              or(
                gt(newer.decidedAt, approvals.decidedAt),
                and(eq(newer.decidedAt, approvals.decidedAt), gt(newer.id, approvals.id))
              )
            )
          )}`,
        // A granted follow-up is no longer an off-hooks recovery row. Its denial
        // remains in SQLite for audit; a new refusal has its own newer history row.
        sql`NOT EXISTS ${db
          .select({ id: answered.id })
          .from(answered)
          .where(
            and(
              eq(answered.capabilityId, HOOKS),
              eq(answered.state, 'granted'),
              eq(answered.retryOf, approvals.id)
            )
          )}`
      )
    )
    .orderBy(desc(approvals.decidedAt), desc(approvals.id))
    .limit(page.limit + 1)
    .all();
  const shown = rows.slice(0, page.limit);
  const last = shown.at(-1);
  const running = runningReviews(db);
  return {
    approvals: shown.map((row) => declinedHookCard(db, toCard, running, row)),
    next: rows.length > page.limit && last ? ([last.decidedAt ?? '', last.id] as const) : null,
  };
}

/** The folder and package of every live, unexpired hook review, as `folder\0package`. */
function runningReviews(db: Db): Set<string> {
  return new Set(
    db
      .select()
      .from(approvals)
      .where(and(eq(approvals.capabilityId, HOOKS), isNull(approvals.consumedAt)))
      .all()
      .filter((row) => row.state !== 'denied' && Date.parse(row.expiresAt) > Date.now())
      .flatMap((row) => {
        const request = storedHookRequest(row.packageRequest);
        return request ? [`${request.projectPath}\0${request.packageName}`] : [];
      })
  );
}

/** One declined row as the history shows it. */
function declinedHookCard(
  db: Db,
  toCard: (row: ApprovalRow) => PendingApproval,
  running: ReadonlySet<string>,
  row: ApprovalRow
) {
  const request = storedHookRequest(row.packageRequest);
  const reviewPending = !!request && running.has(`${request.projectPath}\0${request.packageName}`);
  const retried = db
    .select({ id: approvals.id })
    .from(approvals)
    .where(eq(approvals.retryOf, row.id))
    .get();
  return {
    approval: toCard(row),
    declineKind: row.declineKind ?? ('refused' as const),
    canAskAgain: !retried && !reviewPending && request !== undefined,
    reviewPending,
    askedAgain: retried !== undefined,
  };
}

/** Create a fresh pending row exactly once for this denial; no consent is cleared or granted. */
export function reaskHook(
  db: Db,
  id: string,
  input: ApprovalRequestInput,
  makeRow: (input: ApprovalRequestInput) => { row: ApprovalRow; token: string },
  announce: (row: ApprovalRow) => void
): ApprovalTicket | HookReaskFailure {
  const original = declinedHookRequest(db, id);
  const next = input.packageRequest;
  if (!original) return 'not_declined';
  if (
    input.capabilityId !== 'harness.project_hooks' ||
    next?.kind !== 'hooks' ||
    next.request.projectPath !== original.projectPath ||
    next.request.packageName !== original.packageName
  )
    return 'unavailable';
  const made = makeRow({ ...input, passive: true });
  const row = { ...made.row, retryOf: id };
  const result = db.transaction(() => {
    const source = db.select().from(approvals).where(eq(approvals.id, id)).get();
    if (source?.state !== 'denied') return 'not_declined' as const;
    if (db.select({ id: approvals.id }).from(approvals).where(eq(approvals.retryOf, id)).get())
      return 'already_reasked' as const;
    const active = db
      .select()
      .from(approvals)
      .where(and(eq(approvals.capabilityId, 'harness.project_hooks'), isNull(approvals.consumedAt)))
      .all()
      .some((candidate) => {
        const request = storedHookRequest(candidate.packageRequest);
        return (
          candidate.state !== 'denied' &&
          Date.parse(candidate.expiresAt) > Date.now() &&
          request?.projectPath === original.projectPath &&
          request.packageName === original.packageName
        );
      });
    if (active) return 'already_reasked' as const;
    // The old follower may not have polled yet. Persist its real no before
    // ending that receipt; an unreadable card was never a lasting refusal.
    if (source.declineKind !== 'incomplete') recordHookRefusal(original);
    db.insert(approvals).values(row).run();
    // End any old follower before it can turn its delayed receipt into a new refusal.
    if (source.consumedAt === null)
      db.update(approvals)
        .set({ consumedAt: new Date().toISOString() })
        .where(eq(approvals.id, id))
        .run();
    return undefined;
  });
  if (result) return result;
  announce(row);
  return { approvalId: row.id, token: made.token, expiresAt: row.expiresAt };
}

/** Only a row linked by the person-only re-ask path may review an existing refusal. */
export function isReaskedHook(db: Db, binding: ApprovalBinding): boolean {
  const rows = db
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.capabilityId, binding.capabilityId),
        eq(approvals.inputHash, binding.inputHash)
      )
    )
    .all();
  return rows.some((row) => {
    if (
      !row.retryOf ||
      row.consumedAt ||
      row.state === 'denied' ||
      Date.parse(row.expiresAt) <= Date.now()
    )
      return false;
    const source = db.select().from(approvals).where(eq(approvals.id, row.retryOf)).get();
    return source?.capabilityId === 'harness.project_hooks' && source.state === 'denied';
  });
}

/** Full requests of live person-requested reviews, rebuilt from SQLite after restart. */
export function reaskedHookRequests(db: Db) {
  return db
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.capabilityId, 'harness.project_hooks'),
        isNotNull(approvals.retryOf),
        isNull(approvals.consumedAt)
      )
    )
    .all()
    .filter((row) => row.state !== 'denied' && Date.parse(row.expiresAt) > Date.now())
    .flatMap((row) => {
      const request = storedHookRequest(row.packageRequest);
      return request ? [request] : [];
    });
}
