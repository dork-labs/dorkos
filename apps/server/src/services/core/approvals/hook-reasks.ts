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
import { CLEARED_REQUEST_TEXT } from '../../../lib/approvals/cleared-request-text.js';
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

/** The most declined rows one page reads before it stops, short, with a cursor (DOR-4982). */
const SCAN_CAP = 2_000;

/** One field of a stored hook request, or NULL for a row whose request can't be read. */
function hookField(stored: SQLWrapper, field: 'projectPath' | 'packageName'): SQL {
  return sql`CASE WHEN json_valid(${stored}) AND json_extract(${stored}, '$.kind') = 'hooks'
    THEN json_extract(${stored}, ${`$.request.${field}`}) END`;
}

/** Newest decision first, the higher id first on a tie: the rows after `key`. */
function declinedAfter(key: DeclinedHookKey | undefined): SQL | undefined {
  if (!key) return undefined;
  const [at, id] = key;
  return or(lt(approvals.decidedAt, at), and(eq(approvals.decidedAt, at), lt(approvals.id, id)));
}

/**
 * Whether a later decline of the same package in the same folder replaces
 * this one. Both rows are keyed through `storedHookRequest`, the shape check:
 * a row whose stored request fails it is its own key, so it always shows and
 * never hides another. SQL narrows the candidates by the raw fields first.
 */
function replacedByLater(db: Db, row: ApprovalRow): boolean {
  const request = storedHookRequest(row.packageRequest);
  if (!request) return false;
  const later = db
    .select({ packageRequest: approvals.packageRequest })
    .from(approvals)
    .where(
      and(
        eq(approvals.capabilityId, HOOKS),
        eq(approvals.state, 'denied'),
        sql`${hookField(approvals.packageRequest, 'projectPath')} = ${request.projectPath}`,
        sql`${hookField(approvals.packageRequest, 'packageName')} = ${request.packageName}`,
        or(
          gt(approvals.decidedAt, row.decidedAt ?? ''),
          and(eq(approvals.decidedAt, row.decidedAt ?? ''), gt(approvals.id, row.id))
        )
      )
    )
    .all();
  return later.some((other) => {
    const stored = storedHookRequest(other.packageRequest);
    return (
      stored?.projectPath === request.projectPath && stored.packageName === request.packageName
    );
  });
}

/**
 * One page of the declined hook history, newest decision first, the higher id
 * first on a tie (DOR-4982). Each package in each folder shows its latest
 * decline only, and none whose ask-again was granted; the rows are read in
 * that order from the cursor and filtered before the page is cut, so an older
 * decline of a package on an earlier page never comes back. At most
 * {@link SCAN_CAP} rows are read for one page: past that the page may be short,
 * with a cursor to go on. Never returns token or full-request fields.
 *
 * @param db - The approvals database.
 * @param toCard - Builds a row's card.
 * @param page - The last row of the page before, if any, the page size, and (for tests) the
 *   most rows one page reads, {@link SCAN_CAP} when left out.
 */
export function declinedHookPage(
  db: Db,
  toCard: (row: ApprovalRow) => PendingApproval,
  page: { after?: DeclinedHookKey; limit: number; scanCap?: number }
) {
  const cap = page.scanCap ?? SCAN_CAP;
  const answered = alias(approvals, 'answered');
  // A granted follow-up is no longer an off-hooks recovery row. Its denial
  // remains in SQLite for audit; a new refusal has its own newer history row.
  const notAnswered = sql`NOT EXISTS ${db
    .select({ id: answered.id })
    .from(answered)
    .where(
      and(
        eq(answered.capabilityId, HOOKS),
        eq(answered.state, 'granted'),
        eq(answered.retryOf, approvals.id)
      )
    )}`;
  const shown: ApprovalRow[] = [];
  let after = page.after;
  let scanned = 0;
  let exhausted = false;
  while (shown.length <= page.limit && scanned < cap) {
    const want = Math.min(page.limit + 1, cap - scanned);
    const chunk = db
      .select()
      .from(approvals)
      .where(
        and(
          eq(approvals.capabilityId, HOOKS),
          eq(approvals.state, 'denied'),
          declinedAfter(after),
          notAnswered
        )
      )
      .orderBy(desc(approvals.decidedAt), desc(approvals.id))
      .limit(want)
      .all();
    for (const row of chunk) {
      scanned++;
      after = [row.decidedAt ?? '', row.id];
      if (!replacedByLater(db, row)) shown.push(row);
      if (shown.length > page.limit) break;
    }
    if (chunk.length < want) {
      exhausted = true;
      break;
    }
  }
  const rows = shown.slice(0, page.limit);
  const last = rows.at(-1);
  const next: DeclinedHookKey | null =
    shown.length > page.limit && last
      ? [last.decidedAt ?? '', last.id]
      : !exhausted && scanned >= cap && after
        ? after
        : null;
  const running = runningReviews(db);
  return {
    approvals: rows.map((row) => declinedHookCard(db, toCard, running, row)),
    next,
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
        .set({ consumedAt: new Date().toISOString(), ...CLEARED_REQUEST_TEXT })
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
