/**
 * Program claims (DOR-5463): a session outside DorkOS, holding its own API key,
 * claims a ticket or pull request so the owner's other programs, and anyone
 * reading who works on it, see it is taken.
 *
 * What a program claim is, and is not:
 * - **Held by a program**, by its API key's record id, which reaches the claim
 *   doors only as `context.caller` (a verified key, set by the server's one
 *   caller builder). The key itself never reaches this module.
 * - **Exclusive inside one claim space**: all of one owner's programs share one
 *   (the table's primary key, owner and item, is the lock). Across spaces
 *   nothing is refused: a program's claim never blocks an agent's chat, and a
 *   chat's never blocks a program. Each answer names the other live holders as
 *   private spans (`./claim-others.ts`).
 * - **Bounded in time**: it ends on release; after {@link CLAIM_IDLE_LIMIT_MS}
 *   with no verified call from the program (any call renews every claim it
 *   holds, {@link ProgramClaimService.renew}); and at once when its key is
 *   revoked, deleted, turned off or expired ({@link ProgramClaimService.endForKey},
 *   and the sweep at the latest). A key that no longer works can't renew.
 * - **Advisory.** No permission, merge or launch decision reads it.
 *
 * Every claim, refusal, release, lapse and end is an audit row whose target
 * names only the item: never another holder, a key or a note. (In a request's
 * scope the row's actor is the calling program, as for any call it makes.) Every claim and every end
 * is also handed to the recorder in the lock's own transaction
 * (`./program-claim-links.ts`), which writes it into the work graph.
 *
 * @module services/conversations/claims/program-claim-service
 */
import {
  and,
  eq,
  gte,
  inArray,
  workProgramClaims,
  type Db,
  type DbTransaction,
  type WorkProgramClaimRow,
} from '@dorkos/db';
import { formatEntityRef, parseEntityRef, type EntityRef } from '@dorkos/shared/entity-ref';
import { sanitizeIdentity } from '@dorkos/shared/untrusted-text';
import type { WorkKind } from '@dorkos/shared/work-graph-reads';
import { logger } from '../../../lib/logger.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import type { OtherClaimHolder } from '@dorkos/shared/program-schemas';
import { otherLiveHolders } from './claim-others.js';
import {
  programClaimRecorder,
  type ProgramClaimChange,
  type ProgramClaimRecorder,
  type ProgramClaimWriter,
} from './program-claim-links.js';
import { CLAIM_IDLE_LIMIT_MS, CLAIM_NOTE_MAX_LENGTH } from './work-claim-service.js';

/** The program holding a claim, as `context.caller` names it. */
export interface ProgramClaimHolder {
  /** The account that owns the program: its claim space. */
  readonly accountId: string;
  /** The program: its API key's record id. */
  readonly keyId: string;
}

/** A program's own live claim, as the claim doors report it to that program. */
export interface ProgramClaim {
  /** The ticket or pull request, in its canonical spelling. */
  ref: string;
  /** What the program said it is doing. Untrusted text. */
  note: string | null;
  /** When it was claimed (ISO 8601). */
  claimedAt: string;
  /** When the program last made a verified call (ISO 8601). */
  lastSeenAt: string;
  /** When it lapses unless the program calls again (ISO 8601). */
  lapsesAt: string;
}

/** What a claim came to. */
export type ProgramClaimResult =
  | { ok: true; claim: ProgramClaim; renewed: boolean; others: OtherClaimHolder[] }
  | { ok: false; code: 'CLAIM_HELD' };

/** What a release came to. */
export type ProgramReleaseResult = { ok: true } | { ok: false; code: 'NOT_CLAIMED' | 'NOT_YOURS' };

/** What the service needs. */
export interface ProgramClaimServiceDeps {
  /** The DorkOS database. */
  db: Db;
  /** The program ids among these whose keys still work (known, on, not expired). */
  liveKeys: (keyIds: readonly string[]) => ReadonlySet<string>;
  /** The clock, in epoch milliseconds. Tests pin it. */
  now?: () => number;
  /** Where each change's history goes; the one set at startup when left out. */
  recordChange?: ProgramClaimRecorder;
  /** Records one audit event, in the request's scope when there is one: `recordAudit` at boot. */
  audit: (input: RecordAuditInput) => void;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** A note as kept: sanitized, and `null` for none, an empty one or one of only spaces. */
function cleanNote(note: string | undefined): string | null {
  return (note ? sanitizeIdentity(note, CLAIM_NOTE_MAX_LENGTH) : undefined) || null;
}

function toClaim(row: WorkProgramClaimRow): ProgramClaim {
  return {
    ref: row.itemRef,
    note: row.note,
    claimedAt: row.claimedAt,
    lastSeenAt: row.lastSeenAt,
    lapsesAt: iso(Date.parse(row.lastSeenAt) + CLAIM_IDLE_LIMIT_MS),
  };
}

/** The work item a stored ref spells, or `null` for one this build can't read. */
function itemOf(ref: string): EntityRef<WorkKind> | null {
  const parsed = parseEntityRef(ref);
  return parsed.ok && (parsed.value.kind === 'ticket' || parsed.value.kind === 'pr')
    ? { kind: parsed.value.kind, id: parsed.value.id }
    : null;
}

/** Claims, renews, lists and releases work for one owner's programs. */
export class ProgramClaimService {
  private readonly db: Db;
  private readonly liveKeys: ProgramClaimServiceDeps['liveKeys'];
  private readonly now: () => number;
  private readonly recordChange: () => ProgramClaimRecorder | null;
  private readonly recordAudit: (input: RecordAuditInput) => void;

  /**
   * Build the service over the database.
   *
   * @param deps - The database, the key check, the audit writer and, in tests, a clock and a recorder.
   */
  constructor(deps: ProgramClaimServiceDeps) {
    this.db = deps.db;
    this.liveKeys = deps.liveKeys;
    this.now = deps.now ?? (() => Date.now());
    const given = deps.recordChange;
    this.recordChange = given ? () => given : programClaimRecorder;
    this.recordAudit = deps.audit;
  }

  /**
   * Claim an item for a program. A program that already holds it renews it.
   *
   * @param holder - The program, from `context.caller`.
   * @param item - The ticket or pull request.
   * @param note - What the program is doing. On a renewal, absent keeps the old
   *   note and an empty one clears it.
   */
  claim(holder: ProgramClaimHolder, item: EntityRef<WorkKind>, note?: string): ProgramClaimResult {
    const ref = formatEntityRef({ kind: item.kind, id: item.id });
    const at = iso(this.now());
    const ended: ProgramClaimWriter[] = [];
    const result = this.db.transaction((tx) => {
      const stale = this.endIfStale(tx, holder.accountId, ref);
      if (stale) ended.push(stale);
      const inserted = tx
        .insert(workProgramClaims)
        .values({
          ownerAccountId: holder.accountId,
          itemRef: ref,
          keyId: holder.keyId,
          note: cleanNote(note),
          claimedAt: at,
          lastSeenAt: at,
        })
        .onConflictDoNothing()
        .run();
      const row = this.row(tx, holder.accountId, ref)!;
      if (inserted.changes > 0) {
        this.note(tx, {
          transition: 'claimed',
          keyId: holder.keyId,
          item,
          at,
          writer: 'claim-tool',
        });
        return { ok: true as const, row, renewed: false };
      }
      if (row.keyId !== holder.keyId) return { ok: false as const, code: 'CLAIM_HELD' as const };
      tx.update(workProgramClaims)
        .set({ lastSeenAt: at, ...(note === undefined ? {} : { note: cleanNote(note) }) })
        .where(this.at(holder.accountId, ref))
        .run();
      return { ok: true as const, row: this.row(tx, holder.accountId, ref)!, renewed: true };
    });
    // Audited after the transaction, so no audit write runs inside it.
    for (const writer of ended) this.auditEnd(ref, writer);
    if (!result.ok) {
      // Never who holds it: a program's name and key id are the owner's alone.
      this.audit('program_claim.claimed', ref, 'refused', 'another program holds it');
      return result;
    }
    if (!result.renewed) this.audit('program_claim.claimed', ref, 'ok');
    return {
      ok: true,
      claim: toClaim(result.row),
      renewed: result.renewed,
      others: this.others(item, holder),
    };
  }

  /**
   * Release an item the program holds. Only the program that holds it can. An
   * item only a chat (or another owner's program) holds is not this program's
   * to release, and stays held.
   *
   * @param holder - The program, from `context.caller`.
   * @param item - The ticket or pull request.
   */
  release(holder: ProgramClaimHolder, item: EntityRef<WorkKind>): ProgramReleaseResult {
    const ref = formatEntityRef({ kind: item.kind, id: item.id });
    const at = iso(this.now());
    const ended: ProgramClaimWriter[] = [];
    type Outcome = { ok: false; code: 'NOT_CLAIMED' | 'NOT_YOURS' } | 'released';
    const outcome = this.db.transaction((tx): Outcome => {
      const stale = this.endIfStale(tx, holder.accountId, ref);
      if (stale) ended.push(stale);
      const row = this.row(tx, holder.accountId, ref);
      if (row && row.keyId !== holder.keyId) return { ok: false, code: 'NOT_YOURS' };
      if (!row) return { ok: false, code: 'NOT_CLAIMED' };
      tx.delete(workProgramClaims).where(this.at(holder.accountId, ref)).run();
      this.note(tx, {
        transition: 'released',
        keyId: holder.keyId,
        item,
        at,
        writer: 'release-tool',
      });
      return 'released';
    });
    for (const writer of ended) this.auditEnd(ref, writer);
    if (outcome === 'released') {
      this.audit('program_claim.released', ref, 'ok');
      return { ok: true };
    }
    // Nothing of this program's: someone else's hold is still not this program's to end.
    if (outcome.code === 'NOT_CLAIMED' && this.others(item, holder).length > 0)
      return { ok: false, code: 'NOT_YOURS' };
    return outcome;
  }

  /**
   * The program's own live claims, in no order (the door pages them newest
   * first); stale ones end first.
   *
   * @param holder - The program, from `context.caller`.
   */
  list(holder: ProgramClaimHolder): ProgramClaim[] {
    this.sweep();
    return this.db
      .select()
      .from(workProgramClaims)
      .where(
        and(
          eq(workProgramClaims.ownerAccountId, holder.accountId),
          eq(workProgramClaims.keyId, holder.keyId)
        )
      )
      .all()
      .map(toClaim);
  }

  /**
   * Note that a program made a verified call, keeping every claim it holds
   * from lapsing. A claim already past the idle limit stays lapsed: the sweep
   * ends it at the time it lapsed.
   *
   * @param keyId - The program whose key just verified.
   */
  renew(keyId: string): void {
    const now = this.now();
    this.db
      .update(workProgramClaims)
      .set({ lastSeenAt: iso(now) })
      .where(
        and(
          eq(workProgramClaims.keyId, keyId),
          gte(workProgramClaims.lastSeenAt, iso(now - CLAIM_IDLE_LIMIT_MS))
        )
      )
      .run();
  }

  /**
   * End every claim a program holds because its key is gone or no longer
   * works: each ends now, as `released`, written by `program-removed`.
   *
   * @param keyId - The program.
   */
  endForKey(keyId: string): void {
    const rows = this.db
      .select()
      .from(workProgramClaims)
      .where(eq(workProgramClaims.keyId, keyId))
      .all();
    for (const row of rows) {
      const ended = this.db.transaction((tx) =>
        this.end(tx, row, iso(this.now()), 'program-removed')
      );
      if (ended) this.auditEnd(row.itemRef, 'program-removed');
    }
  }

  /**
   * End every claim that lapsed or whose key no longer works. Boot, a timer
   * and every list run it, so a revoked key's claim ends by the next sweep at
   * the latest.
   *
   * @returns How many claims ended.
   */
  sweep(): number {
    const rows = this.db.select().from(workProgramClaims).all();
    const working = this.liveKeys([...new Set(rows.map((row) => row.keyId))]);
    let count = 0;
    for (const row of rows) {
      const writer = this.staleness(row, working);
      if (!writer) continue;
      const ended = this.db.transaction((tx) =>
        this.end(tx, row, this.endTime(row, writer), writer)
      );
      if (ended) {
        count += 1;
        this.auditEnd(row.itemRef, writer);
      }
    }
    return count;
  }

  /** The other live holders of an item, outside this program's claim space. */
  private others(item: EntityRef<WorkKind>, holder: ProgramClaimHolder): OtherClaimHolder[] {
    return otherLiveHolders({ db: this.db, now: this.now(), liveKeys: this.liveKeys }, item, {
      ownerAccountId: holder.accountId,
    });
  }

  /** Why a row should end now, or `null` while it stands. */
  private staleness(
    row: WorkProgramClaimRow,
    working: ReadonlySet<string>
  ): ProgramClaimWriter | null {
    if (!working.has(row.keyId)) return 'program-removed';
    return this.now() - Date.parse(row.lastSeenAt) > CLAIM_IDLE_LIMIT_MS ? 'lapse-sweep' : null;
  }

  /**
   * When a stale row's span ends: a lapse at the moment it lapsed, the idle
   * limit after the program was last seen; a key's end now, when it is seen.
   */
  private endTime(row: WorkProgramClaimRow, writer: ProgramClaimWriter): string {
    return writer === 'lapse-sweep'
      ? iso(Date.parse(row.lastSeenAt) + CLAIM_IDLE_LIMIT_MS)
      : iso(this.now());
  }

  /** End the item's row in this claim space when it went stale, inside the caller's transaction. */
  private endIfStale(tx: DbTransaction, accountId: string, ref: string): ProgramClaimWriter | null {
    const row = this.row(tx, accountId, ref);
    if (!row) return null;
    const writer = this.staleness(row, this.liveKeys([row.keyId]));
    if (!writer) return null;
    return this.end(tx, row, this.endTime(row, writer), writer) ? writer : null;
  }

  /** Delete one row and record its end, if it is still there. */
  private end(
    tx: DbTransaction,
    row: WorkProgramClaimRow,
    at: string,
    writer: ProgramClaimWriter
  ): boolean {
    const removed = tx
      .delete(workProgramClaims)
      .where(and(this.at(row.ownerAccountId, row.itemRef), eq(workProgramClaims.keyId, row.keyId)))
      .run();
    if (removed.changes === 0) return false;
    const item = itemOf(row.itemRef);
    if (item) this.note(tx, { transition: 'released', keyId: row.keyId, item, at, writer });
    return true;
  }

  private at(accountId: string, ref: string) {
    return and(eq(workProgramClaims.ownerAccountId, accountId), eq(workProgramClaims.itemRef, ref));
  }

  private row(
    db: Pick<Db, 'select'>,
    accountId: string,
    ref: string
  ): WorkProgramClaimRow | undefined {
    return db.select().from(workProgramClaims).where(this.at(accountId, ref)).get();
  }

  /** Hand a change to the recorder in its transaction. A recorder's failure never fails the claim. */
  private note(tx: DbTransaction, change: ProgramClaimChange): void {
    const record = this.recordChange();
    if (!record) return;
    try {
      record(tx, change);
    } catch (err) {
      logger.warn('[program-claims] the claim history was not recorded', {
        transition: change.transition,
        writer: change.writer,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }

  private auditEnd(ref: string, writer: ProgramClaimWriter): void {
    if (writer === 'lapse-sweep')
      this.audit('program_claim.expired', ref, 'ok', 'its program made no call for two hours');
    else this.audit('program_claim.released', ref, 'ok', 'its program’s key no longer works');
  }

  private audit(action: string, ref: string, outcome: 'ok' | 'refused', reason?: string): void {
    const verb = action.split('.')[1];
    this.recordAudit({
      action,
      operation: action === 'program_claim.claimed' ? 'create' : 'remove',
      target: { type: 'program_claim', id: ref },
      outcome,
      ...(reason ? { reason } : {}),
      summary: outcome === 'refused' ? `Claim on ${ref} refused` : `Program claim ${verb}: ${ref}`,
    });
  }
}

/**
 * What each of these programs said it is doing on one item, while it still
 * holds the claim (DOR-5463): for the owner's view of who works on it, and for
 * no one else. A program with no live claim on the item, or no note, is absent.
 *
 * @param db - The DorkOS database.
 * @param item - The ticket or pull request.
 * @param keyIds - The programs.
 */
export function programClaimNotes(
  db: Db,
  item: EntityRef<WorkKind>,
  keyIds: readonly string[]
): Map<string, string> {
  if (keyIds.length === 0) return new Map();
  const ref = formatEntityRef({ kind: item.kind, id: item.id });
  const notes = new Map<string, string>();
  for (const row of db
    .select({ keyId: workProgramClaims.keyId, note: workProgramClaims.note })
    .from(workProgramClaims)
    .where(and(eq(workProgramClaims.itemRef, ref), inArray(workProgramClaims.keyId, [...keyIds])))
    .all()) {
    if (row.note !== null) notes.set(row.keyId, row.note);
  }
  return notes;
}
