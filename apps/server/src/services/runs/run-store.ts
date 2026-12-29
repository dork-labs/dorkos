/**
 * The run record's store: the only code that reads or writes `turn_runs`
 * (spec `turns-survive-restarts` §4, DOR-5159).
 *
 * One row per attempt of a turn. The store answers in the port's own types
 * (`@dorkos/shared/turn-port`), never in Drizzle rows (§4.2), and it checks
 * every status change against {@link canTransition}: an illegal pair throws
 * {@link IllegalRunTransitionError} and writes nothing. Every write is one
 * synchronous `better-sqlite3` transaction. Opened on its own it is
 * `immediate`; opened while another transaction is open on the same
 * connection (the queue store's `atomically`, a deferred transaction, or a
 * Drizzle `tx` it was handed) it is a savepoint inside that one, and the
 * outer transaction's mode stands. That nesting is how a queue row and its run
 * change together (§5, item 1).
 *
 * **A chat's id.** Every reader that looks runs up by a chat resolves the id
 * through {@link chatKeyOf}, the very function the queue's own readers use
 * (`queueKeyOf` in `session/resolution/session-key-registry.ts`), so a run is
 * never looked up under an id its queue rows are not kept under (§4.1).
 *
 * Who calls which method is {@link createRunFactsSink} (the dispatcher's
 * facts) and `run-stops.ts` (stops). This file keeps the record honest.
 *
 * @module services/runs/run-store
 */
import { ulid } from 'ulidx';
import {
  and,
  desc,
  isNull,
  eq,
  inArray,
  isNotNull,
  max,
  notInArray,
  or,
  sql,
  turnRuns,
  LIVE_TURN_RUN_STATUSES,
  type Db,
} from '@dorkos/db';
import { canTransition, type RunStatus, type TurnUsageQuery } from '@dorkos/shared/turn-port';
import { chatKeyOf } from '../session/turn-port/index.js';
import { marksColumn, patchColumns, seatColumnsAt, toRun } from './run-rows.js';
import {
  frozenRunQueries,
  hasRunForKey,
  selectEndedPendingExtensionStop,
  selectForeignExpired,
  selectLiveRuns,
  selectOpeningStart,
  selectOwnLiveRuns,
  selectOwnTurnsRunning,
  selectTurnUsageChats,
  selectTurnUsageGroups,
  selectRowlessWithoutStart,
  selectRunsForChat,
  selectStartOwner,
  selectWaitingRuns,
} from './run-queries.js';
import {
  IllegalRunTransitionError,
  type NewRun,
  type RunEndingDetail,
  type RunPatch,
  type RequeueCause,
  type RunStoreOptions,
  type TurnRun,
} from './run-types.js';

export { isUniqueViolation } from './run-rows.js';
export { isUndecided } from './run-types.js';
// The record's types, from where they are defined.
export type * from './run-types.js';

/** How long a live run's lease lasts after each renewal (§4.1, §7.1). */
export const RUN_LEASE_MS = 60_000;

/** How often the owner renews the leases of its live runs (§4.1). */
export const RUN_LEASE_RENEW_MS = 20_000;

/** The run record over the machine store's `turn_runs` table. */
export class RunStore {
  /** The same extension source handles handover and holds uncertain cancellations. */
  readonly intents: RunStoreOptions['extensionStarts'];
  private readonly now: () => number;
  /**
   * Rowless `queued` runs whose words this process holds in memory (a
   * refusing caller's trigger, waiting in the dispatcher's pending set). See
   * {@link retireDeadRuns}.
   */
  private readonly heldWords = new Set<string>();
  /** The runs each open store transaction dropped from `heldWords`, innermost last. */
  private readonly dropFrames: string[][] = [];

  /**
   * Open the store over the machine store.
   *
   * @param db - The machine store.
   * @param opts - The boot epoch and, in tests, the clock.
   * @param frozen - Each run's frozen level and marks and its helpers' metering: the only reads
   *   and writes of those columns (C11-3). Always the default; a parameter only to stay small.
   */
  constructor(
    private readonly db: Db,
    private readonly opts: RunStoreOptions,
    readonly frozen = frozenRunQueries(db)
  ) {
    this.now = opts.now ?? (() => Date.now());
    this.intents = opts.extensionStarts;
  }

  /** Whether this process still holds the owner of one of its own live runs. */
  private holds(runId: string): boolean {
    return this.opts.ownerHolds?.(runId) ?? true;
  }

  /**
   * Note that this process holds a rowless `queued` run's words in memory: the
   * dispatcher put it back in line itself (transition 8). Created runs are
   * noted by {@link create}; any move out of `queued` forgets the run.
   *
   * @param runId - The run.
   */
  holdWords(runId: string): void {
    this.heldWords.add(runId);
  }

  /** This process's boot epoch. */
  get epoch(): string {
    return this.opts.epoch;
  }

  /** Run `fn` as one immediate transaction, or inside the one already open. */
  transaction<T>(fn: () => T): T {
    // Runs this frame dropped from `heldWords` go back if it rolls back, so a
    // run whose move out of `queued` never committed is still held. A frame
    // that commits hands them to the frame around it, if any, which may still
    // roll back. Known edge: a store frame that commits inside a caller's own
    // transaction (the queue's `atomically`) that then rolls back keeps the
    // drop; no such caller moves a rowless run out of `queued` today.
    this.dropFrames.push([]);
    try {
      const result = this.db.transaction(() => fn(), { behavior: 'immediate' });
      const dropped = this.dropFrames.pop()!;
      this.dropFrames.at(-1)?.push(...dropped);
      return result;
    } catch (error) {
      for (const id of this.dropFrames.pop()!) this.heldWords.add(id);
      throw error;
    }
  }

  /** One run by id, optionally read through the current owner's transaction. */
  get(runId: string, db: Pick<Db, 'select'> = this.db): TurnRun | undefined {
    const row = db.select().from(turnRuns).where(eq(turnRuns.id, runId)).get();
    return row ? toRun(row) : undefined;
  }

  /** Read one exact run only if it belongs to the requested canonical chat. */
  getForChat(runId: string, chatId: string): TurnRun | undefined {
    const run = this.get(runId);
    return run?.sessionId === chatKeyOf(chatId) ? run : undefined;
  }

  /** Read the saved original extension start and its title for this space and chat. */
  openingExtensionStart(spaceId: string, chatId: string) {
    return selectOpeningStart(this.db, spaceId, chatId);
  }

  /** Read the latest ended original whose Stop still awaits acknowledgement. */
  pendingEndedExtensionStop(spaceId: string, chatKey: string): TurnRun | undefined {
    return selectEndedPendingExtensionStop(this.db, spaceId, chatKey);
  }

  /** Test exact stored ownership, including ended runs, inside the caller's transaction. */
  readonly hasRunForKey = hasRunForKey;

  /** The turn usage ledger's grouped read, joined to the runs here (DOR-5015). */
  usageGroups(query: TurnUsageQuery) {
    return selectTurnUsageGroups(this.db, query);
  }

  /** The chats with turn usage in a window, for a caller's visibility check (DOR-5015). */
  usageChats(from: string, to: string): string[] {
    return selectTurnUsageChats(this.db, from, to);
  }

  /** Resolve the chat's canonical key and return its runs, oldest first. */
  listForChat(chatKey: string): TurnRun[] {
    return selectRunsForChat(this.db, chatKeyOf(chatKey));
  }

  /**
   * Many chats' runs in one read, oldest first, each list under the id it was
   * asked by: what a reader of a whole tree of chats asks.
   *
   * @param chatKeys - The chats.
   */
  listForChats(chatKeys: readonly string[]): Map<string, TurnRun[]> {
    const askedBy = new Map<string, string[]>();
    for (const id of new Set(chatKeys)) {
      const key = chatKeyOf(id);
      askedBy.set(key, [...(askedBy.get(key) ?? []), id]);
    }
    const found = new Map<string, TurnRun[]>(chatKeys.map((id) => [id, []]));
    const keys = [...askedBy.keys()];
    for (let i = 0; i < keys.length; i += 500) {
      const rows = this.db
        .select()
        .from(turnRuns)
        .where(inArray(turnRuns.sessionId, keys.slice(i, i + 500)))
        .orderBy(turnRuns.chatSeq)
        .all();
      for (const row of rows) {
        const run = toRun(row);
        for (const id of askedBy.get(row.sessionId) ?? []) found.get(id)!.push(run);
      }
    }
    return found;
  }

  /**
   * What every device is shown of a chat (§4.6), as the record stands: its
   * waiting and live runs, oldest first, and the run that ended last with
   * whether a later run continues it. Reads only; {@link liveRunOf} retires.
   *
   * @param chatId - The chat, by any id it has had.
   */
  shownRunsOf(chatId: string): { open: TurnRun[]; lastEnded?: TurnRun; continued: boolean } {
    const chatKey = chatKeyOf(chatId);
    const open = this.db
      .select()
      .from(turnRuns)
      .where(
        and(
          eq(turnRuns.sessionId, chatKey),
          inArray(turnRuns.status, ['queued', ...LIVE_TURN_RUN_STATUSES])
        )
      )
      .orderBy(turnRuns.chatSeq)
      .all()
      .map(toRun);
    const ended = this.db
      .select()
      .from(turnRuns)
      .where(and(eq(turnRuns.sessionId, chatKey), inArray(turnRuns.status, ['ended', 'settled'])))
      .orderBy(desc(turnRuns.chatSeq))
      .get();
    if (!ended) return { open, continued: false };
    const next = this.db
      .select({ id: turnRuns.id })
      .from(turnRuns)
      .where(eq(turnRuns.continuesRunId, ended.id))
      .get();
    return { open, lastEnded: toRun(ended), continued: next !== undefined };
  }

  /**
   * The chat's live run (`starting`, `started` or `running`), if it has one.
   *
   * Every read of a chat's live run comes through here, and each one retires
   * first whatever a gone boot left live in that chat ({@link retireDeadRuns}),
   * so no reader can ever be held behind a turn nobody runs.
   *
   * @param chatId - The chat, by any id it has had.
   */
  liveRunOf(chatId: string): TurnRun | undefined {
    const chatKey = chatKeyOf(chatId);
    return this.transaction(() => {
      this.retireDeadRuns(chatKey);
      const row = this.db
        .select()
        .from(turnRuns)
        .where(
          and(
            eq(turnRuns.sessionId, chatKey),
            inArray(turnRuns.status, [...LIVE_TURN_RUN_STATUSES])
          )
        )
        .get();
      return row ? toRun(row) : undefined;
    });
  }

  /**
   * Every chat's live run, oldest first (§3.4.1, T17b). Retires what a gone
   * boot left live first, as {@link liveRunOf} does for one chat, so no reader
   * counts a turn nobody runs.
   */
  liveRuns(): TurnRun[] {
    return this.transaction(() => {
      this.retireDeadRuns();
      return selectLiveRuns(this.db);
    });
  }

  /**
   * Retire what nobody is running any more, in one chat (or every chat). The
   * one place this rule lives; {@link liveRunOf} runs it before every read of
   * a chat's live run, so no reader is ever held behind a turn nobody runs.
   *
   * A live run whose owner is gone: another boot owned it and its lease ran
   * out (§7.1), or this boot owns it and no longer holds its in-memory owner
   * (`RunStoreOptions.ownerHolds`; a write that failed left it live). An
   * owner that is gone is an observation, so only what was observed is
   * written:
   *
   * - `starting`: its launch never reached `turn_start` in a live process, so
   *   the runtime never saw its words. Back to `queued` (transition 8).
   * - `started`: ended (11) with the ending a `turn_end` recorded, else
   *   `process_died`, and `delivery: unknown`. Its `in_turn` queue row is
   *   left as it is: only a settle deletes one, so recovery (T15) can still
   *   hand the words back as a draft.
   * - `running`: ended (12) the same way.
   *
   * A `queued` run with no queue row whose words this process does not hold
   * and that nothing will hand over: an earlier boot made it, its words were
   * in that process's memory (or its source has no start left to read them
   * with), and they are gone. Cancelled (5) as `start_lost`, or it would
   * read as waiting forever. A run with a pending or leased `start_turn`
   * effect keeps its words at the source and is exempt. After the effect
   * ends, an offered extension start waits for the original computer's
   * decision when the source hold is wired. With the instance lock
   * skipped, two servers sharing one data folder would cancel each other's
   * waiting rowless runs, as each holds only its own.
   *
   * What follows a dead run is recovery's to decide at boot (T15), so
   * `recovery_decided_at` stays empty.
   *
   * @param chatKey - Only this chat's runs (as its queue rows are kept), when given.
   */
  retireDeadRuns(chatKey?: string): void {
    this.transaction(() => {
      for (const run of this.deadLiveRuns(chatKey)) {
        if (run.status === 'starting') {
          this.move(run, 'queued', { ownerEpoch: null, leaseUntil: null });
        } else {
          // The lease stays: it is the run's last sign of life, which recovery reads (§7.3).
          this.endTurn(run, 'process_died', {}, run.leaseUntil);
        }
      }
      for (const run of selectRowlessWithoutStart(this.db, chatKey)) {
        if (this.heldWords.has(run.id) || this.unownedStart(run)) continue;
        if (this.intents?.().deferCancel(run, 'start_lost')) continue;
        this.move(run, 'cancelled', {
          waitReason: null,
          endedAt: this.stamp(),
          endingDetail: { ...run.endingDetail, cancelledBecause: 'start_lost' },
        });
      }
    });
  }

  /**
   * End a `started` or `running` run (transitions 11, 12) with the ending it
   * already recorded at `turn_end`, else `fallback`. A run ended from
   * `started` records `delivery: unknown`.
   *
   * @param run - The run, `started` or `running`.
   * @param fallback - The ending when none was recorded.
   * @param detail - What to add to `ending_detail`.
   * @param leaseUntil - The lease it keeps; none, unless it died with its owner.
   */
  endTurn(
    run: TurnRun,
    fallback: NonNullable<TurnRun['ending']>,
    detail: RunEndingDetail = {},
    leaseUntil: number | null = null
  ): void {
    this.move(run, 'ended', {
      ending: run.ending ?? fallback,
      leaseUntil,
      endedAt: this.stamp(),
      endingDetail: {
        ...run.endingDetail,
        ...detail,
        ...(run.status === 'started' ? { delivery: 'unknown' } : {}),
      },
    });
  }

  /**
   * The newest run that waits on a queue row, whatever its status.
   *
   * @param queueMessageId - The row.
   */
  findByQueueMessage(queueMessageId: string): TurnRun | undefined {
    const rows = this.db
      .select()
      .from(turnRuns)
      .where(eq(turnRuns.queueMessageId, queueMessageId))
      .orderBy(turnRuns.chatSeq)
      .all();
    const row = rows.at(-1);
    return row ? toRun(row) : undefined;
  }

  /**
   * The run its source made under this key (§6.4), if one was made.
   *
   * @param startKey - The key.
   */
  findByStartKey(startKey: string): TurnRun | undefined {
    const row = this.db.select().from(turnRuns).where(eq(turnRuns.startKey, startKey)).get();
    return row ? toRun(row) : undefined;
  }

  /**
   * The newest run whose words wait at this source (`<kind>:<id>`), whatever its status.
   *
   * @param sourceRef - Where its caller keeps its words.
   */
  findBySource(sourceRef: string): TurnRun | undefined {
    const row = this.db
      .select()
      .from(turnRuns)
      .where(eq(turnRuns.sourceRef, sourceRef))
      .orderBy(desc(turnRuns.chatSeq))
      .get();
    return row ? toRun(row) : undefined;
  }

  /**
   * The waiting runs that hold a place in an agent's line (`agent_place`, T10b):
   * room triggers' runs still `queued`, lowest place first.
   */
  waitingPlaced(): TurnRun[] {
    return this.db
      .select()
      .from(turnRuns)
      .where(and(eq(turnRuns.status, 'queued'), isNotNull(turnRuns.agentPlace)))
      .orderBy(turnRuns.agentPlace)
      .all()
      .map(toRun);
  }

  /** The runs waiting for an account with room (`account_out`, DOR-5190), oldest first. */
  accountWaits(): TurnRun[] {
    return selectWaitingRuns(this.db).filter((run) => run.waitReason === 'account_out');
  }

  /** Every run that waits to start, in any chat, oldest first. */
  waitingRuns(): TurnRun[] {
    return selectWaitingRuns(this.db);
  }

  /** The highest `agent_place` any run has had, or 0: a new place goes above it. */
  highestAgentPlace(): number {
    const highest = this.db
      .select({ value: max(turnRuns.agentPlace) })
      .from(turnRuns)
      .where(isNotNull(turnRuns.agentPlace))
      .get();
    return highest?.value ?? 0;
  }

  /**
   * The room runs whose place a restart must keep (a room's slots, T10b and
   * T10b-2): live ones, whoever owns them; ones a restart cut, undecided or
   * decided `continued` (the caller keeps a continued one only while its
   * continuation is still to be made); and continuations not started yet.
   */
  roomRunsKeepingPlaces(): TurnRun[] {
    const cut = inArray(turnRuns.ending, ['process_died', 'shutdown']);
    const open = or(
      isNull(turnRuns.recoveryDecidedAt),
      sql`json_extract(${turnRuns.endingDetail}, '$.restart') = 'continued'`
    );
    const keeping = or(
      inArray(turnRuns.status, ['starting', 'started', 'running']),
      and(eq(turnRuns.status, 'ended'), cut, open),
      and(eq(turnRuns.status, 'queued'), isNotNull(turnRuns.continuesRunId))
    );
    const ofRoom = sql`json_extract(${turnRuns.originJson}, '$.kind') = 'room'`;
    return this.db.select().from(turnRuns).where(and(ofRoom, keeping)).all().map(toRun);
  }

  /**
   * Runs whose ending waits on recovery (§7.1): `process_died` or `shutdown`
   * and not decided yet, of one chat or every chat, oldest first.
   *
   * @param chatKey - Only this chat's, as its queue rows are kept, when given.
   */
  undecidedRuns(chatKey?: string): TurnRun[] {
    return this.db
      .select()
      .from(turnRuns)
      .where(
        and(
          eq(turnRuns.status, 'ended'),
          inArray(turnRuns.ending, ['process_died', 'shutdown']),
          isNull(turnRuns.recoveryDecidedAt),
          ...(chatKey !== undefined ? [eq(turnRuns.sessionId, chatKey)] : [])
        )
      )
      .orderBy(turnRuns.chatSeq)
      .all()
      .map(toRun);
  }

  /**
   * Every run of a chain, its first and each continuation.
   *
   * @param chainId - The chain: its first run's id.
   */
  runsInChain(chainId: string): TurnRun[] {
    return this.db.select().from(turnRuns).where(eq(turnRuns.chainId, chainId)).all().map(toRun);
  }

  /**
   * How many continuations a chain already has (§7.1, "in a row").
   *
   * @param chainId - The chain: its first run's id.
   */
  continuationsInChain(chainId: string): number {
    return this.db
      .select({ id: turnRuns.id })
      .from(turnRuns)
      .where(and(eq(turnRuns.chainId, chainId), isNotNull(turnRuns.continuesRunId)))
      .all().length;
  }

  /**
   * A chat's continuation that has not started yet (§7.5), if it has one.
   *
   * @param chatKey - The chat, as its queue rows are kept.
   */
  waitingContinuationOf(chatKey: string): TurnRun | undefined {
    const row = this.db
      .select()
      .from(turnRuns)
      .where(
        and(
          eq(turnRuns.sessionId, chatKey),
          eq(turnRuns.status, 'queued'),
          isNotNull(turnRuns.continuesRunId)
        )
      )
      .get();
    return row ? toRun(row) : undefined;
  }

  /**
   * Create a run: `queued` (transition 1) or a runtime's own `running` turn
   * (transition 2). Its `chat_seq` is allocated in the same transaction.
   *
   * @param input - The run.
   * @param onInsert - Synchronous source write before holding or announcing the inserted run.
   * @returns The run as stored.
   */
  create(input: NewRun, onInsert?: (chatId: string, id: string, attempt: number) => void): TurnRun {
    if (!canTransition(null, input.status)) {
      throw new IllegalRunTransitionError(input.id ?? '(new)', null, input.status);
    }
    return this.transaction(() => {
      const id = input.id ?? ulid();
      const chatKey = chatKeyOf(input.chatKey);
      const last = this.db
        .select({ seq: max(turnRuns.chatSeq) })
        .from(turnRuns)
        .where(eq(turnRuns.sessionId, chatKey))
        .get();
      const at = new Date(this.now()).toISOString();
      this.db
        .insert(turnRuns)
        .values({
          id,
          sessionId: chatKey,
          chatSeq: (last?.seq ?? 0) + 1,
          chainId: input.continues?.chainId ?? id,
          startKey: input.startKey ?? null,
          ...(input.continues
            ? {
                continuesRunId: input.continues.id,
                attempt: input.continues.attempt + 1,
                attemptReason: 'restart' as const,
              }
            : {}),
          agentId: input.agentId ?? null,
          folderAgentId: input.folderAgentId ?? null,
          originJson: input.origin ? JSON.stringify(input.origin) : null,
          marks: marksColumn(input.origin),
          openedBy: input.openedBy,
          status: input.status,
          queueMessageId: input.queueMessageId ?? null,
          sourceRef: input.sourceRef ?? null,
          agentPlace: input.agentPlace ?? null,
          notAfter: input.notAfter ?? null,
          askedByRef: input.askedByRef ?? null,
          runtime: input.runtime ?? null,
          runtimeTurnRef: input.runtimeTurnRef ?? null,
          // The chat's room seat now, from the space's own seat row; never written again.
          ...seatColumnsAt(this.db, [input.chatKey, chatKey]),
          createdAt: at,
          ...(input.status === 'running' && { ...this.lease(), startedAt: at, deliveredAt: at }),
        })
        .run();
      const run = this.get(id)!;
      onInsert?.(input.chatKey, run.id, run.attempt);
      if (input.status === 'queued' && input.queueMessageId === undefined) this.heldWords.add(id);
      this.opts.onChanged?.(chatKey);
      if (input.openedBy === 'runtime') this.opts.onReadingChanged?.(id);
      return run;
    });
  }

  /**
   * Move a run to a new status, checked against the transition table, with
   * the columns that change beside it. Writes only if the run is still in the
   * status it was read in, so two writers can never both move it.
   *
   * @param run - The run, as just read.
   * @param to - The status to move it to.
   * @param patch - Columns to set in the same write.
   * @param cause - Why a run goes back in line, when it does (T11b; see {@link RequeueCause}).
   * @returns The run as stored after the move.
   * @throws {IllegalRunTransitionError} When the pair is not one of the fifteen.
   */
  move(run: TurnRun, to: RunStatus, patch: RunPatch = {}, cause?: RequeueCause): TurnRun {
    if (!canTransition(run.status, to)) throw new IllegalRunTransitionError(run.id, run.status, to);
    return this.transaction(() => {
      const changed = this.db
        .update(turnRuns)
        .set({ status: to, ...patchColumns(patch) })
        .where(and(eq(turnRuns.id, run.id), eq(turnRuns.status, run.status)))
        .run().changes;
      if (changed === 0) throw new IllegalRunTransitionError(run.id, run.status, to);
      if (to !== 'queued' && this.heldWords.delete(run.id)) this.dropFrames.at(-1)?.push(run.id);
      const moved = this.get(run.id)!;
      if (to === 'ended') this.opts.onEnded?.(moved);
      this.opts.onMoved?.(moved, run.status, cause);
      return moved;
    });
  }

  /**
   * `ended` runs that are ready to settle (transition 13): their ending needs
   * no recovery (see {@link isUndecided}) and none of their effects is still
   * `pending` or `leased`. Oldest first.
   *
   * @param limit - At most this many.
   */
  endedRunsToSettle(limit: number): TurnRun[] {
    return this.db
      .select()
      .from(turnRuns)
      .where(
        and(
          eq(turnRuns.status, 'ended'),
          or(
            notInArray(turnRuns.ending, ['process_died', 'shutdown']),
            isNotNull(turnRuns.recoveryDecidedAt)
          ),
          sql`NOT EXISTS (SELECT 1 FROM "turn_effects" AS "open"
            WHERE "open"."run_id" = ${turnRuns.id} AND "open"."state" IN ('pending', 'leased'))`
        )
      )
      .orderBy(turnRuns.endedAt)
      .limit(limit)
      .all()
      .map(toRun);
  }

  /**
   * Set columns without moving the status: an ending observed at `turn_end`, a
   * stop request, a person's ask opening.
   *
   * @param runId - The run.
   * @param patch - The columns.
   */
  annotate(runId: string, patch: RunPatch): void {
    const wasWaiting =
      patch.waitingOnPerson !== undefined ? this.get(runId)?.waitingOnPerson : undefined;
    this.db.update(turnRuns).set(patchColumns(patch)).where(eq(turnRuns.id, runId)).run();
    const chatKey = this.opts.onChanged && this.get(runId)?.sessionId;
    if (chatKey) this.opts.onChanged?.(chatKey);
    if (wasWaiting !== undefined && wasWaiting !== patch.waitingOnPerson) {
      this.opts.onReadingChanged?.(runId);
    }
  }

  /**
   * A chat's runs read differently though no run was written: its queue was
   * reordered, so a waiting run's place changed (§4.6, `queuePosition`).
   *
   * @param chatId - The chat, by any id it has had.
   */
  noteChatChanged(chatId: string): void {
    this.opts.onChanged?.(chatKeyOf(chatId));
  }

  /** The owner columns a run gets when it goes live: this boot, leased from now. */
  lease(): { ownerEpoch: string; leaseUntil: number } {
    return { ownerEpoch: this.opts.epoch, leaseUntil: this.now() + RUN_LEASE_MS };
  }

  /** Now, as the ISO 8601 text the record's times use. */
  stamp(): string {
    return new Date(this.now()).toISOString();
  }

  /**
   * Renew the lease of every live run this boot owns and still holds the
   * in-memory owner of (§4.1). A run whose owner is gone is left to lapse.
   *
   * @returns How many leases were renewed.
   */
  renewLeases(): number {
    const held = selectOwnLiveRuns(this.db, this.epoch).filter((run) => this.holds(run.id));
    if (held.length === 0) return 0;
    return this.db
      .update(turnRuns)
      .set({ leaseUntil: this.now() + RUN_LEASE_MS })
      .where(
        and(
          inArray(
            turnRuns.id,
            held.map((run) => run.id)
          ),
          inArray(turnRuns.status, [...LIVE_TURN_RUN_STATUSES])
        )
      )
      .run().changes;
  }

  /** Read an owned start, an unowned hold, or no receipt-aware start at all. */
  startOwner(run: Pick<TurnRun, 'id' | 'origin'>) {
    return selectStartOwner(this.db, this.intents, run);
  }

  /** A persisted extension start remains pending when this boot cannot prove ownership. */
  unownedStart(run: Pick<TurnRun, 'id' | 'origin'>): boolean {
    return this.startOwner(run) === 'unowned';
  }

  /**
   * Every live run whose owner is gone: another boot owned it and its lease
   * ran out (§7.1), or this boot owns it and no longer holds its in-memory
   * owner. A run this boot still holds is never dead, however late its lease,
   * which is what keeps a laptop's sleep from killing its own turns.
   *
   * @param chatKey - Only this chat's, when given.
   */
  deadLiveRuns(chatKey?: string): TurnRun[] {
    const foreign = selectForeignExpired(this.db, this.opts.epoch, this.now(), chatKey);
    const own = selectOwnLiveRuns(this.db, this.epoch, chatKey);
    return [...foreign, ...own.filter((run) => !this.holds(run.id))];
  }

  /**
   * This boot's runs that are `started` or `running`: what a graceful
   * shutdown ends.
   */
  ownTurnsRunning(): TurnRun[] {
    return selectOwnTurnsRunning(this.db, this.opts.epoch);
  }

  /**
   * Move one waiting run to another chat, after that chat's runs, when its
   * queue row moved there.
   *
   * @param run - The run, `queued`.
   * @param toChatKey - The chat its row now waits on, as its queue rows are kept.
   */
  moveToChat(run: TurnRun, toChatKey: string): void {
    if (run.sessionId === toChatKey) return;
    this.transaction(() => {
      const tail =
        this.db
          .select({ value: max(turnRuns.chatSeq) })
          .from(turnRuns)
          .where(eq(turnRuns.sessionId, toChatKey))
          .get()?.value ?? 0;
      this.db
        .update(turnRuns)
        .set({ sessionId: toChatKey, chatSeq: tail + 1 })
        .where(and(eq(turnRuns.id, run.id), eq(turnRuns.status, 'queued')))
        .run();
      this.opts.onChanged?.(run.sessionId);
      this.opts.onChanged?.(toChatKey);
    });
  }

  /**
   * Move a chat's runs to a new id, after any runs already there, so
   * `chat_seq` stays unique and in order. Exact ids, never resolved: it runs
   * in the transaction that moves the chat's queue rows, before the new id is
   * linked.
   *
   * Throws when both ids hold a live run (the one-live-run index refuses the
   * move): nothing moves, the runs stay under the old id, and the queue
   * store's caller logs both ids and still moves its rows. Known edge: the
   * runs then stay under the old id until something moves them by hand.
   *
   * @param fromChatKey - The id they are kept under.
   * @param toChatKey - The id they move to.
   * @throws When both chats hold a live run.
   */
  rekeyChat(fromChatKey: string, toChatKey: string): void {
    if (fromChatKey === toChatKey) return;
    this.transaction(() => {
      const moving = selectRunsForChat(this.db, fromChatKey);
      if (moving.length === 0) return;
      const tail =
        this.db
          .select({ value: max(turnRuns.chatSeq) })
          .from(turnRuns)
          .where(eq(turnRuns.sessionId, toChatKey))
          .get()?.value ?? 0;
      moving.forEach((run, index) => {
        this.db
          .update(turnRuns)
          .set({ sessionId: toChatKey, chatSeq: tail + index + 1 })
          .where(eq(turnRuns.id, run.id))
          .run();
      });
      this.opts.onChanged?.(fromChatKey);
      this.opts.onChanged?.(toChatKey);
    });
  }
}
