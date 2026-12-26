/**
 * How one audit row is built and appended: the chain link and the redaction
 * (see `audit-log.ts` for both rules). Split out so a caller that must write
 * its audit row inside its own transaction can (DOR-5604's id fold); every
 * other caller goes through `AuditLog.record`, which never throws.
 *
 * @module services/record/audit/audit-append
 */
import { createHash } from 'node:crypto';
import { ulid } from 'ulidx';
import { auditEvents, desc, type DbTransaction } from '@dorkos/db';
import type {
  AuditActor,
  AuditApprover,
  AuditChange,
  AuditEvent,
  AuditLinks,
  AuditOperation,
  AuditOutcome,
  AuditSource,
  AuditTarget,
  AuditVisibility,
} from '@dorkos/shared/audit-schemas';
import { canonicalJson } from './canonical-json.js';
import { redactAuditText, redactChange, storableText } from './audit-redaction.js';

/** What the first row links to: 64 zeros. */
export const GENESIS_HASH = '0'.repeat(64);

/** What a caller hands {@link AuditLog.record}. The log fills in the rest. */
export interface AuditInput {
  /** When it happened; defaults to now. */
  at?: string;
  /** Who acted. */
  actor: AuditActor;
  /** Who the actor was acting for. */
  onBehalfOf?: AuditEvent['onBehalfOf'];
  /** Which credential acted, hashed. */
  credential?: AuditEvent['credential'];
  /** Where it came in. */
  source: AuditSource;
  /** `domain.verb`. */
  action: string;
  /** The broad kind of operation. */
  operation: AuditOperation;
  /** What was acted on, or `null` for nothing in particular. */
  target?: AuditTarget | null;
  /** How it came out. */
  outcome: AuditOutcome;
  /** A short error. */
  error?: string;
  /** What changed. */
  change?: AuditChange[];
  /** Why, when the actor said. */
  reason?: string;
  /** Records elsewhere this event points at. */
  links?: AuditLinks;
  /** One plain line for the app. */
  summary: string;
  /** Who may read it; defaults to `space`. */
  visibility?: AuditVisibility;
  /** Account ids, required when `visibility` is `participants`. */
  participants?: string[];
  /**
   * `'outside'` for an allowed call by a caller the member directory made no member of
   * (spec `member-checks` §7.2), set only from the gate's answer; absent for a member.
   * Any other value is refused: the row is not written.
   */
  member?: 'outside';
  /** Who said yes on the card this action waited for (DOR-5626); absent when none was answered. */
  approver?: AuditApprover;
}

/** The only value the member mark may hold (closed, spec `member-checks` §7.2). */
export const MEMBER_MARKS: readonly string[] = ['outside'];

/** One stored row of `audit_events`. */
export type AuditRow = typeof auditEvents.$inferSelect;

/** JSON for a nullable column: `null` stays SQL NULL. */
function json(value: unknown): string | null {
  return value === undefined ? null : canonicalJson(value);
}

/**
 * The object a row's hash is computed over: every stored column except `hash`,
 * keyed by its SQL column name, `actor_program_id`, `member` and `approver` only when
 * set (so a row written before any of them existed keeps its hash). Spelled out rather
 * than derived, because this list IS the contract a verifier implements.
 *
 * @param row - The row as stored.
 * @internal Exported for testing.
 */
export function hashInput(row: Omit<AuditRow, 'hash'>): Record<string, unknown> {
  return {
    seq: row.seq,
    id: row.id,
    at: row.at,
    space_id: row.spaceId,
    actor_id: row.actorId,
    actor_kind: row.actorKind,
    actor_name: row.actorName,
    ...(row.actorProgramId !== null ? { actor_program_id: row.actorProgramId } : {}),
    on_behalf_of: row.onBehalfOf,
    credential: row.credential,
    source: row.source,
    session_id: row.sessionId,
    action: row.action,
    operation: row.operation,
    target_type: row.targetType,
    target_id: row.targetId,
    target_name: row.targetName,
    container_id: row.containerId,
    outcome: row.outcome,
    error: row.error,
    change: row.change,
    reason: row.reason,
    links: row.links,
    summary: row.summary,
    visibility: row.visibility,
    participants: row.participants,
    // Keyed only when set, never as null: a row without the mark hashes byte for byte
    // as every row did before the column existed (member-checks §7.2).
    ...(row.member !== null ? { member: row.member } : {}),
    ...(row.approver !== null ? { approver: row.approver } : {}),
    prev_hash: row.prevHash,
  };
}

/**
 * Compute a row's link in the chain.
 *
 * @param row - The row as stored, without its own hash.
 * @returns Lowercase hex SHA-256.
 */
export function computeAuditHash(row: Omit<AuditRow, 'hash'>): string {
  return createHash('sha256')
    .update(row.prevHash + canonicalJson(hashInput(row)), 'utf8')
    .digest('hex');
}

/**
 * The row with every text column as SQLite stores it, so the hash is taken over
 * what a verifier reads back.
 */
function asStored(row: Omit<AuditRow, 'hash'>): Omit<AuditRow, 'hash'> {
  return Object.fromEntries(
    Object.entries(row).map(([column, value]) => [
      column,
      typeof value === 'string' ? storableText(value) : value,
    ])
  ) as Omit<AuditRow, 'hash'>;
}

/**
 * Append one event inside the caller's transaction. Throws on anything it
 * refuses or cannot write, so the caller's transaction rolls back with it.
 *
 * @param tx - The open transaction.
 * @param input - What happened.
 * @returns The row as stored.
 * @throws {Error} When the event is malformed or the insert fails.
 */
export function appendAuditRow(tx: DbTransaction, input: AuditInput): AuditRow {
  const visibility = input.visibility ?? 'space';
  if (visibility === 'participants' && !input.participants?.length) {
    throw new Error('a participants-only event must name its participants');
  }
  if (input.member !== undefined && !MEMBER_MARKS.includes(input.member)) {
    throw new Error('a member mark may only be outside');
  }
  const target = input.target ?? null;
  const last = tx
    .select({ seq: auditEvents.seq, hash: auditEvents.hash })
    .from(auditEvents)
    .orderBy(desc(auditEvents.seq))
    .limit(1)
    .get();
  const unhashed = asStored({
    seq: (last?.seq ?? 0) + 1,
    id: ulid(),
    at: input.at ?? new Date().toISOString(),
    spaceId: null,
    actorId: input.actor.accountId,
    actorKind: input.actor.kind,
    actorName: input.actor.name,
    actorProgramId: input.actor.kind === 'program' ? input.actor.programId : null,
    onBehalfOf: input.onBehalfOf?.length ? json(input.onBehalfOf) : null,
    credential: json(input.credential),
    source: canonicalJson(input.source),
    sessionId: input.source.sessionId ?? null,
    action: input.action,
    operation: input.operation,
    targetType: target?.type ?? null,
    // A target's id is swept like its name: a runtime tool's target is a command
    // line, which can carry a key in either. A contract for every caller: an id
    // holding a credential-shaped run (32+ hex, a known token prefix) is stored
    // with that run redacted, so never key a lookup on such an id.
    targetId: target ? redactAuditText(target.id) : null,
    targetName: target?.name !== undefined ? redactAuditText(target.name) : null,
    containerId: target?.containerId ?? null,
    outcome: input.outcome,
    error: input.error !== undefined ? redactAuditText(input.error) : null,
    change: input.change?.length ? json(redactChange(input.change)) : null,
    reason: input.reason !== undefined ? redactAuditText(input.reason) : null,
    links: input.links ? json(input.links) : null,
    summary: redactAuditText(input.summary),
    visibility,
    participants: visibility === 'participants' ? json(input.participants) : null,
    member: input.member ?? null,
    approver: input.approver ? json(input.approver) : null,
    prevHash: last?.hash ?? GENESIS_HASH,
  });
  const stored: AuditRow = { ...unhashed, hash: computeAuditHash(unhashed) };
  tx.insert(auditEvents).values(stored).run();
  return stored;
}
