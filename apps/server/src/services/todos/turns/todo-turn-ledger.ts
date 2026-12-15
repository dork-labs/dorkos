/**
 * The to-do turn ledger (`todo_turns`), read and written for {@link TodoTurns}: the rows that wait,
 * the rows that started, and whether a started row's run is still live.
 *
 * A to-do waits as one row (`retry`, `queued` or `held`) and starts as a new `started` row in the
 * same write that drops its waiting ones. A started row is live until its run ends, read from the
 * run record ({@link TodoTurnLedgerDeps.turnLive}), never from whether a chat is streaming. Once
 * its end is handled, its `reason` says so ({@link RUN_ENDED}, {@link RUN_ENDED_ASKED}).
 *
 * @module services/todos/turns/todo-turn-ledger
 */
import { ulid } from 'ulidx';
import type { TodoLedgerFacts } from './todo-turn-states.js';
import {
  and,
  eq,
  inArray,
  isNull,
  ne,
  todoTurns,
  type Db,
  type TodoRow,
  type TodoTurnRow,
} from '@dorkos/db';

/** The statuses of a row that still waits to start. */
const WAITING = ['retry', 'queued', 'held'] as const;

/** The one hold the runner never lifts by itself: a chain too deep waits for the person. */
export const HELD_DEPTH = 'depth over 2';

/** Why a to-do waits after its chat or level could not be settled. */
export const LAUNCH_FAILED = 'launch failed';

/** Why a charged to-do waits: the rooms' shared hourly budget is spent. */
export const ROOMS_BUDGET = 'rooms budget';

/** Why a to-do waits with nothing wrong: its agent's slots are full. */
export const WAITING_FOR_A_SLOT = 'waiting for a free slot';

/** Why a to-do asked for again waits: the turn it asked for before has not ended. */
export const LAST_RUN_LIVE = 'its last run is still going';

/** Why a charged to-do waits for the next UTC day: Security's daily guard is spent. */
export const DAILY_GUARD = 'daily cap';

/** How long a to-do a launch failure or the rooms' budget turned back waits before a new try. */
const RETRY_AFTER_MS = 10 * 60 * 1000;

/**
 * A started row's `reason` once its run ended and nobody was asked: the to-do was closed, gone,
 * given to someone else, or a newer run took its place (DOR-5703).
 */
export const RUN_ENDED = 'run ended';

/** A started row's `reason` once its run ended and whoever gave the to-do was asked (DOR-5703). */
export const RUN_ENDED_ASKED = 'run ended: asked';

/**
 * How many ended turns are remembered before the memory starts over. Forgetting costs only a
 * fresh read of the run record; a turn waiting days on a person is never skipped by age.
 */
const ENDED_MEMORY = 10_000;

/** Whether a waiting row was turned back by something that takes a while to change. */
function retriesLater(turn: Pick<TodoTurnRow, 'status' | 'reason'>): boolean {
  return (
    turn.status === 'retry' &&
    (turn.reason === ROOMS_BUDGET || (turn.reason ?? '').startsWith(LAUNCH_FAILED))
  );
}

/** What the ledger is built from. */
export interface TodoTurnLedgerDeps {
  /** The DorkOS database. */
  readonly db: Db;
  /** The clock. */
  readonly now: () => Date;
  /** Whether a started row's run is still live (the run record), by the row's id. */
  readonly turnLive: (turnId: string) => boolean;
}

/** `YYYY-MM-DD` in UTC. */
function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** Reads and writes `todo_turns`. */
export class TodoTurnLedger {
  /** Started rows whose run has ended: an ended chain never goes live again. */
  private readonly ended = new Set<string>();

  /**
   * Build the ledger.
   *
   * @param deps - The database, the clock and the run record's answer.
   */
  constructor(private readonly deps: TodoTurnLedgerDeps) {}

  /**
   * Every row the runner may try now: waiting rows, except a hold only the person lifts and a
   * daily-cap wait that has not reached its next day.
   */
  tryable(): TodoTurnRow[] {
    const now = this.deps.now();
    const today = utcDay(now);
    const retryBefore = new Date(now.getTime() - RETRY_AFTER_MS).toISOString();
    return this.deps.db
      .select()
      .from(todoTurns)
      .where(inArray(todoTurns.status, [...WAITING]))
      .all()
      .filter((turn) => !(turn.status === 'held' && turn.reason === HELD_DEPTH))
      .filter((turn) => !(turn.status === 'queued' && turn.day >= today))
      .filter((turn) => !(retriesLater(turn) && turn.createdAt > retryBefore));
  }

  /**
   * Leave one waiting row for a to-do, replacing any it had. A row already saying the same, on
   * the same day, is kept as it is, except one turned back for a while: its new row starts the
   * wait again.
   *
   * @param todo - The to-do.
   * @param agentId - The agent it waits on.
   * @param chargedTo - Whose spend its turn will count against.
   * @param wait - Its status and why.
   */
  wait(
    todo: Pick<TodoRow, 'id'>,
    agentId: string,
    chargedTo: string | null,
    wait: { status: Exclude<TodoTurnRow['status'], 'started'>; reason: string }
  ): void {
    const rows = this.waitingOf(todo.id);
    const same = rows.length === 1 && rows[0]!;
    if (
      same &&
      same.status === wait.status &&
      same.reason === wait.reason &&
      same.agentId === agentId &&
      same.chargedTo === chargedTo &&
      same.day === utcDay(this.deps.now()) &&
      !retriesLater(same)
    )
      return;
    this.deps.db.transaction(() => {
      this.dropWaiting(todo.id);
      this.record(todo.id, agentId, chargedTo, wait);
    });
  }

  /**
   * Whether one waiting row still stands: a newer request for its to-do replaces it.
   *
   * @param turnId - The waiting row.
   */
  stillWaiting(turnId: string): boolean {
    const row = this.deps.db.select().from(todoTurns).where(eq(todoTurns.id, turnId)).get();
    return row !== undefined && row.status !== 'started';
  }

  /**
   * Take one waiting row, as the claim that starts its turn.
   *
   * @param turnId - The waiting row.
   * @returns Whether this caller took it; false when a newer request replaced it.
   */
  take(turnId: string): boolean {
    return (
      this.deps.db
        .delete(todoTurns)
        .where(and(eq(todoTurns.id, turnId), inArray(todoTurns.status, [...WAITING])))
        .run().changes === 1
    );
  }

  /**
   * Drop a to-do's waiting rows.
   *
   * @param todoId - The to-do.
   * @returns How many were dropped.
   */
  dropWaiting(todoId: string): number {
    return this.deps.db
      .delete(todoTurns)
      .where(and(eq(todoTurns.todoId, todoId), inArray(todoTurns.status, [...WAITING])))
      .run().changes;
  }

  /**
   * Write one row.
   *
   * @param todoId - The to-do.
   * @param agentId - The agent.
   * @param chargedTo - Whose spend it counts against.
   * @param row - Its status, why, and the chat once started.
   */
  record(
    todoId: string,
    agentId: string,
    chargedTo: string | null,
    row: { status: TodoTurnRow['status']; reason: string | null; sessionId?: string }
  ): TodoTurnRow {
    const at = this.deps.now();
    const turn: TodoTurnRow = {
      id: ulid(),
      todoId,
      agentId,
      chargedTo,
      status: row.status,
      reason: row.reason,
      day: utcDay(at),
      sessionId: row.sessionId ?? null,
      createdAt: at.toISOString(),
      startedAt: row.sessionId !== undefined ? at.toISOString() : null,
    };
    this.deps.db.insert(todoTurns).values(turn).run();
    return turn;
  }

  /**
   * How many turns a charge started today: Security's loop guard counts these.
   *
   * @param chargedTo - The charge.
   */
  startedToday(chargedTo: string): number {
    return this.deps.db
      .select({ id: todoTurns.id })
      .from(todoTurns)
      .where(
        and(
          eq(todoTurns.chargedTo, chargedTo),
          eq(todoTurns.day, utcDay(this.deps.now())),
          eq(todoTurns.status, 'started')
        )
      )
      .all().length;
  }

  /**
   * How many of an agent's to-do turns are live: what its "how many at once" counts.
   *
   * @param agentId - The agent.
   */
  liveOf(agentId: string): number {
    return this.liveIn(eq(todoTurns.agentId, agentId));
  }

  /**
   * Whether a to-do's last turn is still live, so it waits rather than starting a second.
   *
   * @param todoId - The to-do.
   */
  todoLive(todoId: string): boolean {
    return this.liveIn(eq(todoTurns.todoId, todoId)) > 0;
  }

  /**
   * The chat a to-do's latest started turn ran in, for its card's "Show work"; null before one.
   *
   * @param todoId - The to-do.
   */
  lastSessionOf(todoId: string): string | null {
    const started = this.deps.db
      .select({ sessionId: todoTurns.sessionId, startedAt: todoTurns.startedAt })
      .from(todoTurns)
      .where(and(eq(todoTurns.todoId, todoId), eq(todoTurns.status, 'started')))
      .all()
      .filter((turn) => turn.sessionId !== null)
      .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
    return started[0]?.sessionId ?? null;
  }

  /**
   * Whether a to-do has a row waiting to start: a turn already asked for, held or queued.
   *
   * @param todoId - The to-do.
   */
  hasWaiting(todoId: string): boolean {
    return this.waitingOf(todoId).length > 0;
  }

  /**
   * Started rows whose run has ended and whose end nothing has handled yet, oldest first: what
   * the run-end ask reads (DOR-5703).
   */
  endedUnhandled(): TodoTurnRow[] {
    return this.deps.db
      .select()
      .from(todoTurns)
      .where(and(eq(todoTurns.status, 'started'), isNull(todoTurns.reason)))
      .all()
      .filter((turn) => !this.deps.turnLive(turn.id))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * Mark a started row's run end handled, once: the claim that makes its ask go out once, across
   * two run-end events and a restart alike.
   *
   * @param turnId - The started row.
   * @param reason - {@link RUN_ENDED} or {@link RUN_ENDED_ASKED}.
   * @returns Whether this caller marked it; false when something already had.
   */
  markEnded(turnId: string, reason: typeof RUN_ENDED | typeof RUN_ENDED_ASKED): boolean {
    return (
      this.deps.db
        .update(todoTurns)
        .set({ reason })
        .where(
          and(eq(todoTurns.id, turnId), eq(todoTurns.status, 'started'), isNull(todoTurns.reason))
        )
        .run().changes === 1
    );
  }

  /**
   * Which of these to-dos wait for an answer about their last run (DOR-5703): their latest started
   * row's end is handled, and nothing new waits. One read, whatever the list's length.
   *
   * @param todoIds - The to-dos a list shows.
   */
  awaitingAnswer(todoIds: readonly string[]): Set<string> {
    if (todoIds.length === 0) return new Set();
    const rows = this.deps.db
      .select({
        id: todoTurns.id,
        todoId: todoTurns.todoId,
        status: todoTurns.status,
        reason: todoTurns.reason,
      })
      .from(todoTurns)
      .where(inArray(todoTurns.todoId, [...todoIds]))
      .all();
    const latest = new Map<string, { id: string; reason: string | null }>();
    const waiting = new Set<string>();
    for (const row of rows) {
      if (row.status !== 'started') waiting.add(row.todoId);
      else if ((latest.get(row.todoId)?.id ?? '') < row.id) latest.set(row.todoId, row);
    }
    const awaiting = new Set<string>();
    // A handled `reason` is written only once its run ended; a run still going keeps it NULL.
    for (const [todoId, row] of latest) {
      if (row.reason !== null && !waiting.has(todoId)) awaiting.add(todoId);
    }
    return awaiting;
  }

  /**
   * The to-do's latest started row, or undefined before one.
   *
   * @param todoId - The to-do.
   */
  lastStartedOf(todoId: string): TodoTurnRow | undefined {
    // Ids are ULIDs, minted as each row is written: the largest is the latest.
    return this.deps.db
      .select()
      .from(todoTurns)
      .where(and(eq(todoTurns.todoId, todoId), eq(todoTurns.status, 'started')))
      .all()
      .sort((a, b) => b.id.localeCompare(a.id))[0];
  }

  /**
   * One started row while its run's end is not handled yet, or undefined.
   *
   * @param turnId - The started row.
   */
  unhandledStarted(turnId: string): TodoTurnRow | undefined {
    return this.deps.db
      .select()
      .from(todoTurns)
      .where(
        and(eq(todoTurns.id, turnId), eq(todoTurns.status, 'started'), isNull(todoTurns.reason))
      )
      .get();
  }

  /**
   * What a list needs about each of these to-dos: its waiting row, whether a run of it is live,
   * and whether one ever started.
   *
   * @param todoIds - The to-dos a list page holds.
   */
  factsOf(todoIds: readonly string[]): Map<string, TodoLedgerFacts> {
    const facts = new Map<string, TodoLedgerFacts>();
    if (todoIds.length === 0) return facts;
    const rows = this.deps.db
      .select({
        id: todoTurns.id,
        todoId: todoTurns.todoId,
        status: todoTurns.status,
        reason: todoTurns.reason,
        day: todoTurns.day,
      })
      .from(todoTurns)
      .where(inArray(todoTurns.todoId, [...todoIds]))
      .all();
    if (this.ended.size > ENDED_MEMORY) this.ended.clear();
    for (const row of rows) {
      const was = facts.get(row.todoId) ?? { live: false, ranBefore: false };
      if (row.status === 'started') {
        facts.set(row.todoId, { ...was, ranBefore: true, live: was.live || this.isLive(row.id) });
      } else {
        facts.set(row.todoId, { ...was, waiting: row });
      }
    }
    return facts;
  }

  private waitingOf(todoId: string): TodoTurnRow[] {
    return this.deps.db
      .select()
      .from(todoTurns)
      .where(and(eq(todoTurns.todoId, todoId), ne(todoTurns.status, 'started')))
      .all();
  }

  private liveIn(scope: ReturnType<typeof eq>): number {
    const started = this.deps.db
      .select({ id: todoTurns.id })
      .from(todoTurns)
      .where(and(scope, eq(todoTurns.status, 'started')))
      .all();
    if (this.ended.size > ENDED_MEMORY) this.ended.clear();
    return started.filter(({ id }) => this.isLive(id)).length;
  }

  /** Whether one started row's run is live; an ended one is remembered, since it never goes live again. */
  private isLive(turnId: string): boolean {
    if (this.ended.has(turnId)) return false;
    if (this.deps.turnLive(turnId)) return true;
    this.ended.add(turnId);
    return false;
  }
}
