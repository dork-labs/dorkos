/**
 * An agent computer's outbox (spec `space-computer-contract` §7.2, step W14):
 * every run fact and record this computer made that its home has not answered.
 *
 * An entry is written at once, inside the caller's transaction when there is
 * one, so a fact is in the outbox before anything the turn does next; it keeps
 * the boot that made it across a restart, and its id is the one it is sent
 * under every time. Entries go in lanes ({@link laneOf}): one per run, and for
 * entries with no run, one for marks, one for each new id a chat was renamed to,
 * and one for the rest. A lane sends its oldest entry first, and a rename also
 * waits for the older one that gave its chat the id it had. An entry is deleted
 * only when the home has answered it.
 *
 * **Nothing is dropped and nothing is refused for size.** Past
 * {@link OUTBOX_MAX_ENTRIES} entries or {@link OUTBOX_MAX_BYTES} bytes the
 * outbox is full: the computer's status says so, and the home holds its runs
 * until it drains (spec §6.4, `computer_busy`).
 *
 * Only this folder reads or writes `computer_outbox`.
 *
 * @module services/core/session-relay/wire-clients/outbox/outbox-store
 */
import { asc, computerOutbox, eq, sql, type Db } from '@dorkos/db';
import { COMPUTER_STATUS_MAX_OWED } from '@dorkos/shared/wire/status';
import { monotonicFactory } from 'ulidx';

/** The marks that say a turn read, or answers, words from outside the team. */
const OUTSIDE_MARKS = ['outsider', 'cleared_read', 'outside_text', 'room_words'] as const;

/**
 * Whether an entry's body is a record that marks its chat as holding outside words.
 *
 * @param body - A record, or a fact, which never is one.
 */
export function raisesOutsideMark(body: unknown): boolean {
  const { kind, raised } = body as { kind?: unknown; raised?: { mark?: unknown } };
  return kind === 'mark_raised' && OUTSIDE_MARKS.some((mark) => mark === raised?.mark);
}

/** A rename with no run, waiting for its home. */
export interface RenameOwed {
  /** The id the chat went by. */
  from: string;
  /** The id it goes by now. */
  to: string;
  /** Whether it says a mark raised here on the old id may not be home yet. */
  outside: boolean;
}

/**
 * The rename an entry's body is, or `undefined` for anything else.
 *
 * @param body - A record, or a fact, which never is one.
 */
export function renameOf(body: unknown): RenameOwed | undefined {
  const { kind, fromChatId, toChatId, outside } = body as Record<string, unknown>;
  if (kind !== 'runless_rename') return undefined;
  return { from: String(fromChatId), to: String(toChatId), outside: outside === true };
}

/** What starts the lane of one new id. No run's id holds a space. */
const RENAME_LANE = 'rename ';

/** The lane of marks with no run: none waits behind a rename. */
const MARKS_LANE = 'marks ';

/**
 * The lane an entry goes in; {@link ComputerOutbox.heads} groups by the same.
 *
 * @param entry - The entry.
 */
export function laneOf({ runId, body }: Pick<OutboxEntry, 'runId' | 'body'>): string {
  if (runId !== null) return runId;
  const rename = renameOf(body);
  if (rename) return `${RENAME_LANE}${rename.to}`;
  return (body as { kind?: unknown }).kind === 'mark_raised' ? MARKS_LANE : '';
}

/**
 * Most entries before the outbox is full.
 *
 * @internal Exported for testing.
 */
export const OUTBOX_MAX_ENTRIES = 10_000;

/** Most bytes of entries' bodies before the outbox is full. */
const OUTBOX_MAX_BYTES = 64 * 1024 * 1024;

/** One fact or record waiting for its home's answer. */
export interface OutboxEntry {
  /** Its id, a ULID: the call id it goes under. */
  id: string;
  /** The boot that made it. */
  bootId: string;
  /** Its run, or `null` for a record with none. */
  runId: string | null;
  /** A run fact or a record. */
  kind: 'fact' | 'record';
  /** The fact or record. */
  body: unknown;
}

/** What the status says about the outbox. */
export interface OutboxOwed {
  /**
   * The runs with an entry waiting, a fact or a record, oldest first, at most
   * {@link COMPUTER_STATUS_MAX_OWED}. Counting a run's records too only holds
   * it longer, which is the safe way.
   */
  owed: string[];
  /** More runs are owed than `owed` names. */
  owedMore: boolean;
  /** Whether the outbox is past its bound. */
  outboxFull: boolean;
}

/** The computer's outbox, over its machine store. */
export class ComputerOutbox {
  private readonly mint = monotonicFactory();

  /**
   * Open the outbox.
   *
   * @param db - The machine store.
   * @param bootId - This process's boot.
   * @param onAppend - Told after each entry is written, once the writing transaction has
   *   settled: a sender wakes to send it.
   */
  constructor(
    private readonly db: Db,
    private readonly bootId: () => string,
    private readonly onAppend: () => void = () => {}
  ) {}

  /**
   * Write one entry, now.
   *
   * @param kind - A fact or a record.
   * @param runId - Its run, or `null`.
   * @param body - The fact or record, already parsed.
   * @returns The entry's id.
   */
  append(kind: OutboxEntry['kind'], runId: string | null, body: unknown): string {
    const text = JSON.stringify(body);
    const id = this.mint();
    this.db
      .insert(computerOutbox)
      .values({
        id,
        bootId: this.bootId(),
        runId,
        kind,
        body: text,
        bytes: Buffer.byteLength(text, 'utf8'),
        createdAt: Date.now(),
      })
      .run();
    // After the caller's transaction settles, never inside it: nothing leaves before it commits,
    // and a sender's failure can never roll the caller back. A row rolled back is never sent.
    setImmediate(() => {
      try {
        this.onAppend();
      } catch {
        // The sender tries again on its own; the entry is kept either way.
      }
    });
    return id;
  }

  /**
   * The oldest entry of each lane, in the order they were made. A rename whose old id an older
   * one still waiting gave is left out: its home would copy limits that are not all there yet.
   */
  heads(): OutboxEntry[] {
    const kind = sql`json_extract(body, '$.kind')`;
    const lane = sql`CASE WHEN run_id IS NOT NULL THEN run_id WHEN ${kind} = 'runless_rename' THEN ${RENAME_LANE} || json_extract(body, '$.toChatId') WHEN ${kind} = 'mark_raised' THEN ${MARKS_LANE} ELSE '' END`;
    const rows = this.db
      .select()
      .from(computerOutbox)
      .where(
        sql`${computerOutbox.id} IN (SELECT MIN(id) FROM computer_outbox GROUP BY ${lane})
          AND NOT (${computerOutbox.runId} IS NULL AND json_extract(${computerOutbox.body}, '$.kind') = 'runless_rename'
            AND EXISTS (SELECT 1 FROM computer_outbox AS older
              WHERE older.run_id IS NULL AND older.id < ${computerOutbox.id}
                AND json_extract(older.body, '$.kind') = 'runless_rename'
                AND json_extract(older.body, '$.toChatId') = json_extract(${computerOutbox.body}, '$.fromChatId')))`
      )
      .orderBy(asc(computerOutbox.id))
      .all();
    return rows.map((row) => ({
      id: row.id,
      bootId: row.bootId,
      runId: row.runId,
      kind: row.kind,
      body: JSON.parse(row.body) as unknown,
    }));
  }

  /**
   * Forget an entry the home answered.
   *
   * @param id - The entry.
   */
  remove(id: string): void {
    this.db.delete(computerOutbox).where(eq(computerOutbox.id, id)).run();
  }

  /**
   * Whether a run's fact of one kind is waiting here.
   *
   * @param runId - The run.
   * @param kind - The fact's kind.
   */
  holdsFact(runId: string, kind: 'started' | 'ended'): boolean {
    const row = this.db
      .select({ id: computerOutbox.id })
      .from(computerOutbox)
      .where(
        sql`${computerOutbox.runId} = ${runId} AND ${computerOutbox.kind} = 'fact' AND json_extract(${computerOutbox.body}, '$.kind') = ${kind}`
      )
      .get();
    return row !== undefined;
  }

  /** The run of each outside mark waiting here ({@link raisesOutsideMark}); `null` for one with none. */
  marksOwed(): (string | null)[] {
    const mark = sql`json_extract(${computerOutbox.body}, '$.raised.mark')`;
    return this.db
      .selectDistinct({ runId: computerOutbox.runId })
      .from(computerOutbox)
      .where(
        sql`${computerOutbox.kind} = 'record' AND json_extract(${computerOutbox.body}, '$.kind') = 'mark_raised' AND ${mark} IN (${sql.join(
          OUTSIDE_MARKS.map((one) => sql`${one}`),
          sql`, `
        )})`
      )
      .all()
      .map((row) => row.runId);
  }

  /** Every rename with no run waiting here, oldest first. */
  renamesOwed(): RenameOwed[] {
    return this.db
      .select({ body: computerOutbox.body })
      .from(computerOutbox)
      .where(
        sql`${computerOutbox.runId} IS NULL AND json_extract(${computerOutbox.body}, '$.kind') = 'runless_rename'`
      )
      .orderBy(asc(computerOutbox.id))
      .all()
      .flatMap(({ body }) => renameOf(JSON.parse(body)) ?? []);
  }

  /** What the status reports: the runs owed, and whether the outbox is full. */
  owed(): OutboxOwed {
    const runs = this.db
      .select({ runId: computerOutbox.runId })
      .from(computerOutbox)
      .where(sql`${computerOutbox.runId} IS NOT NULL`)
      .groupBy(computerOutbox.runId)
      .orderBy(sql`MIN(${computerOutbox.id})`)
      .limit(COMPUTER_STATUS_MAX_OWED + 1)
      .all()
      .map((row) => row.runId as string);
    const totals = this.db
      .select({ entries: sql<number>`COUNT(*)`, bytes: sql<number>`COALESCE(SUM(bytes), 0)` })
      .from(computerOutbox)
      .get();
    return {
      owed: runs.slice(0, COMPUTER_STATUS_MAX_OWED),
      owedMore: runs.length > COMPUTER_STATUS_MAX_OWED,
      outboxFull:
        (totals?.entries ?? 0) > OUTBOX_MAX_ENTRIES || (totals?.bytes ?? 0) > OUTBOX_MAX_BYTES,
    };
  }
}
