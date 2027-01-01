/**
 * When a to-do's run ends with the to-do still open (ADR `261214-165920`, DOR-5703).
 *
 * The runner never starts an ended run's to-do again by itself: a started to-do leaves no waiting
 * row behind, and only a new ask writes one (`todo-turns.ts`). So when the run ends and the to-do
 * is still open, whoever gave it is asked, once for that run: mark it kept, run it again, or drop
 * it. Who hears it and in what words is `notice/todo-run-ended-ask.ts`.
 *
 * - **Once per run.** The ask's claim is its started row's `reason` (`RUN_ENDED_ASKED`), written
 *   only where nothing has handled that row yet, so two run-end events, two passes and a restart
 *   all ask once. A run whose to-do was closed, moved on, or already asked for again is marked
 *   handled without an ask (`RUN_ENDED`).
 * - **Run again** is the one answer that needs a door of its own: kept and dropped are the usual
 *   to-do changes. It asks the runner for exactly one new run, which waits for every hold and cap
 *   a run waits for (the stop, a pause, the agent's settings, Security's daily guard and chain
 *   depth). Asked again while that run waits or works, it changes nothing.
 * - **One Inbox item.** When the ask goes to the person, it is their one item for that run: the run
 *   record's generic "finished" stays quiet for it ({@link TodoRunEnded.endAsksPerson}).
 *
 * @module services/todos/turns/todo-run-ended
 */
import type { Db, TodoRow, TodoTurnRow } from '@dorkos/db';
import type { TodoRunAgainStatus } from '@dorkos/shared/todo-schemas';
import type { AuditChange } from '@dorkos/shared/audit-schemas';
import { wakeStartKey } from '@dorkos/shared/turn-port';
import { logger } from '../../../lib/logger.js';
import { chargeOf, floorAfter, type TodoActor } from '../todo-authority.js';
import { mayRunAgain, requireMayGiveAgentWork } from '../todo-policy.js';
import { TodoPromiseError } from '../todo-promise-types.js';
import { toTodo, type Todo } from '../todo-service.js';
import type { TodoStore } from '../todo-store.js';
import { todoTurnDecision } from '../todo-turn-power.js';
import { keepWriterRecord } from '../todo-word-marks.js';
import { RUN_ENDED, RUN_ENDED_ASKED, TodoTurnLedger } from './todo-turn-ledger.js';

/** How a to-do turn's run is keyed: this, then the turn's ledger id (`todo-turns.ts` wakes it so). */
const TODO_WAKE_KEY_PREFIX = wakeStartKey('todo', '');

/** The to-do after a "run it again", and what became of the run. */
export interface TodoRunAgainResult {
  /** The to-do as it now stands. */
  readonly todo: Todo;
  /** Whether a new run was asked for, or one was already waiting or working. */
  readonly run: TodoRunAgainStatus;
}

/** What the run-end asks are built from. */
export interface TodoRunEndedDeps {
  /** The DorkOS database (`todo_turns`). */
  readonly db: Db;
  /** The to-dos table. */
  readonly store: Pick<TodoStore, 'get' | 'update'>;
  /** Whether a started turn's run is still live (the run record), by its ledger row's id. */
  turnLive(turnId: string): boolean;
  /** Ask whoever gave the to-do what happens next. Never rejects: a failed ask is logged. */
  ask(todo: TodoRow, turn: TodoTurnRow): Promise<void>;
  /** Whether that ask would go to the person rather than an agent (`runEndedAsked`). */
  asksPerson(todo: TodoRow, turn: TodoTurnRow): boolean;
  /** Ask the runner for a turn for the to-do (`TodoTurns.request`), charged as given. */
  request(row: TodoRow, chargedTo: string | null): void;
  /**
   * Write a change's audit row the way every to-do change does (`TodoService.audit`), which adds
   * the actor, the chain depth and the authority applied.
   */
  audit(row: TodoRow, actor: TodoActor, action: string, change: AuditChange[]): void;
  /** The clock (tests pin it). */
  readonly now?: () => Date;
}

/** Asks about runs that ended with their to-do open, and takes the "run it again" answer. */
export class TodoRunEnded {
  private readonly now: () => Date;
  private readonly ledger: TodoTurnLedger;
  private running: Promise<void> | null = null;
  private next: Promise<void> | null = null;

  /**
   * Build the asks.
   *
   * @param deps - The database, the to-dos table, the run record's answer and the sender.
   */
  constructor(private readonly deps: TodoRunEndedDeps) {
    this.now = deps.now ?? (() => new Date());
    this.ledger = new TodoTurnLedger({ db: deps.db, now: this.now, turnLive: deps.turnLive });
  }

  /**
   * Ask about every run that ended since the last look. Called when a run ends and on the runner's
   * timer. Sweeps never overlap, and one asked for during another runs right after it. Never
   * rejects.
   */
  askAll(): Promise<void> {
    if (!this.running) {
      this.running = this.sweep().finally(() => {
        this.running = null;
      });
      return this.running;
    }
    this.next ??= this.running.then(() => {
      this.next = null;
      return this.askAll();
    });
    return this.next;
  }

  /**
   * Run a to-do again: the answer to the ask (DOR-5703). Only the person, or the agent that gave
   * it, may. The answer is the answerer's words too, so the to-do keeps the lower power and every
   * mark of both (Must 3), and the new run starts from the stored to-do as every run does.
   *
   * @param actor - Who is answering, as the server established it.
   * @param id - The to-do.
   * @throws {TodoPromiseError} `NOT_FOUND`, `HELD_DEVICE`, `NOT_YOURS`, or `NOTHING_TO_CHANGE` for
   *   a to-do that is closed or no agent runs.
   */
  runAgain(actor: TodoActor, id: string): TodoRunAgainResult {
    const row = this.deps.store.get(id);
    if (!row) throw new TodoPromiseError('NOT_FOUND', 'No to-do has that id.');
    requireMayGiveAgentWork(actor);
    if (!mayRunAgain(row, actor)) {
      throw new TodoPromiseError(
        'NOT_YOURS',
        'Only the person, or the agent that gave it, can run it again.'
      );
    }
    if (todoTurnDecision(row).kind === 'none') {
      throw new TodoPromiseError(
        'NOTHING_TO_CHANGE',
        'Only an open to-do given to an agent can run again.'
      );
    }
    const at = this.now().getTime();
    // Still one run: a second answer while it waits or works asks for nothing more.
    if (this.ledger.todoLive(id)) return { todo: toTodo(row, at), run: 'running' };
    if (this.ledger.hasWaiting(id)) return { todo: toTodo(row, at), run: 'waiting' };
    const floor = floorAfter(row, actor);
    keepWriterRecord(id, actor);
    const lowered =
      floor.authority !== row.authority || floor.authorityMarks !== row.authorityMarks;
    const updated = lowered ? (this.deps.store.update(id, floor) ?? row) : row;
    this.deps.audit(
      updated,
      actor,
      'todo.run_again',
      lowered ? [{ field: 'authority', before: row.authority, after: floor.authority }] : []
    );
    this.deps.request(updated, chargeOf(actor));
    return { todo: toTodo(updated, at), run: 'queued' };
  }

  /**
   * Which of these to-dos wait for an answer about their last run, for the app's list and its "Run
   * again" (DOR-5703). One read.
   *
   * @param todoIds - The to-dos a list shows.
   */
  awaitingAnswer(todoIds: readonly string[]): Set<string> {
    return this.ledger.awaitingAnswer(todoIds);
  }

  /** One sweep: claim each ended run's end, then ask about the ones that still ask. */
  private async sweep(): Promise<void> {
    let ended: TodoTurnRow[];
    try {
      ended = this.ledger.endedUnhandled();
    } catch (err) {
      logger.warn('[todos] ended to-do runs could not be read', { error: errorText(err) });
      return;
    }
    for (const turn of ended) {
      try {
        const todo = this.deps.store.get(turn.todoId);
        const asks = todo !== undefined && this.asksAbout(todo, turn);
        // The claim comes first: a run is asked about once, never twice.
        if (!this.ledger.markEnded(turn.id, asks ? RUN_ENDED_ASKED : RUN_ENDED)) continue;
        if (asks) await this.deps.ask(todo, turn);
      } catch (err) {
        logger.warn('[todos] an ended to-do run could not be handled', {
          todoId: turn.todoId,
          error: errorText(err),
        });
      }
    }
  }

  /**
   * Whether this run's end asks anyone: its to-do is still open, still this agent's and still
   * someone else's ask; this is its latest run; and no new run is waiting or working. However long
   * the run took, its end asks: one that waited days on a person still deserves an answer. Runs from
   * before this change were marked handled by the DOR-5703 migration.
   */
  private asksAbout(todo: TodoRow, turn: TodoTurnRow): boolean {
    return this.wouldAsk(todo, turn) && !this.ledger.todoLive(todo.id);
  }

  /**
   * Whether a run, at its `turn_end`, is a to-do run whose end will ask the person: then the ask is
   * the person's one Inbox item for it, and the run record's "finished" stays quiet. The start key
   * names the run itself (its to-do turn's ledger row), so it holds when the chat's id changes, and
   * another turn in the same chat never matches. A run that continues the to-do's after a restart,
   * or one its wake joined, carries another key, and keeps "finished". Read inside the run record's
   * transaction, so it never throws: an unreadable answer is "no".
   *
   * @param startKey - The run's start key, or null for a run no source keyed.
   */
  endAsksPerson(startKey: string | null): boolean {
    if (!startKey?.startsWith(TODO_WAKE_KEY_PREFIX)) return false;
    try {
      const turn = this.ledger.unhandledStarted(startKey.slice(TODO_WAKE_KEY_PREFIX.length));
      const todo = turn && this.deps.store.get(turn.todoId);
      return !!todo && this.wouldAsk(todo, turn) && this.deps.asksPerson(todo, turn);
    } catch (err) {
      logger.warn('[todos] could not tell whether a run’s end asks the person', {
        error: errorText(err),
      });
      return false;
    }
  }

  /** {@link asksAbout} before its run is over: everything but whether the run is still live. */
  private wouldAsk(todo: TodoRow, turn: TodoTurnRow): boolean {
    if (todo.state !== 'open' || todo.agentId !== turn.agentId) return false;
    if (todoTurnDecision(todo).kind === 'none') return false;
    if (this.ledger.lastStartedOf(todo.id)?.id !== turn.id) return false;
    return !this.ledger.hasWaiting(todo.id);
  }
}

/** An error's message, for a log line. */
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
