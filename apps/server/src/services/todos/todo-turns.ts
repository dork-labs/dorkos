/**
 * The one runner for the agent turns to-dos ask for (ADR `261214-165920`, DOR-5701, DOR-5702).
 *
 * An agent's queue is its open to-dos that someone else assigned it. Assigning one queues it: it
 * waits in the ledger (`todo_turns`) and starts when the agent has a free slot, in the To-dos
 * list's own order (`todos.rank` first). It waits and is never dropped. What governs a start:
 *
 * - **The agent's queue settings:** on or off, and how many at once (one by default).
 * - **The install stop** (`work_queue_control`): while set, nothing starts.
 * - **A paused agent:** its to-dos are held, and tried again when it resumes.
 * - **Security's loop guard** (DOR-3088, Must 5), unchanged: a chain deeper than
 *   two (`TODO_TURN_MAX_DEPTH`) waits for the person, no self-assigned turn, and 10 a day per
 *   charge (the agent or outsider whose change asked for it). The owner is never charged, so the
 *   owner's to-dos are never capped. Past 10 the turn waits for the next UTC day.
 * - **The rooms' shared budget**, asked by a charged turn so it counts in the install's wallet.
 *
 * Every one of these is read again at the moment a waiting turn is tried, never carried from when
 * it was held (Security's condition 3). The turn's power is read from the stored to-do at its start
 * (`todoTurnPower`), so a to-do from an outsider starts marked and under its ceiling however long
 * it waited (condition 1).
 *
 * **A started turn is a wake** (spec `turns-survive-restarts` §6.3). Its chat, card and level are
 * settled first; then the `started` row, the dropping of its waiting row, and the wake that starts
 * it are written in one transaction, keyed by the row's id. A restart after that write loses
 * nothing, and one row never starts two turns. A started turn holds its slot until its run ends.
 *
 * @module services/todos/todo-turns
 */
import type { Db, DbTransaction, TodoRow, TodoTurnRow } from '@dorkos/db';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { WakeRequest } from '@dorkos/shared/turn-port';
import type { TodoRun } from '@dorkos/shared/todo-promise-schemas';
import { logger } from '../../lib/logger.js';
import type { TodoChatSeat } from './todo-direct-chat.js';
import { passWriterRecord } from './todo-word-marks.js';
import { todoRunsInDirectChat, todoTurnDecision, todoTurnPower } from './todo-turn-power.js';
import { buildTodoTurnPrompt, type TodoSourceText } from './todo-turn-prompt.js';
import { todoParentOf } from './turns/todo-turn-chain.js';
import {
  DAILY_GUARD,
  HELD_DEPTH,
  LAST_RUN_LIVE,
  LAUNCH_FAILED,
  ROOMS_BUDGET,
  TodoTurnLedger,
  WAITING_FOR_A_SLOT,
} from './turns/todo-turn-ledger.js';
import { todoRunsOf } from './turns/todo-turn-states.js';
import type { TodoParent } from './todo-service.js';

/** How many to-do turns one charge may start in a UTC day: Security's loop guard. */
export const TODO_TURNS_PER_ASSIGNER_PER_DAY = 10;

/** How long settling a turn's chat and level may take before it counts as a failed launch. */
const PREPARE_TIMEOUT_MS = 60_000;

/** What launching a to-do turn is given. */
export interface TodoTurnLaunch {
  /** The to-do. */
  readonly todoId: string;
  /** The agent to run it. */
  readonly agentId: string;
  /** The message it starts with. */
  readonly content: string;
  /** The folder it works in, or absent for the agent's own. */
  readonly folder?: string;
  /** Every bound that holds, or undefined for the agent's own level. */
  readonly permissionCeiling: TurnPermissionCeiling | undefined;
  /** The outsider mark, carried on. */
  readonly carriedMarks: { outsider: true } | undefined;
  /**
   * Whether this turn runs in the person's Direct chat with the agent (`todoRunsInDirectChat`),
   * decided now, at the turn's start, from the stored row.
   */
  readonly inDirectChat: boolean;
  /**
   * Whether the to-do gets a card in the person's Direct chat with the agent: one the person gave
   * it. A to-do one agent gives another is agent-to-agent work, behind the scenes.
   */
  readonly cardForPerson: boolean;
}

/** The saved launch plus an optional local reservation for its fresh target. */
export type PreparedTodo = Omit<WakeRequest['start'], 'origin'> & {
  /** Present only when preparation minted a separate chat. Never part of a saved wake. */
  reserveChat?: (tx: DbTransaction, turn: TodoTurnRow) => void;
  /** The Direct chat's seat, when it runs there: it names the chat. Never part of a saved wake. */
  chatSeat?: TodoChatSeat;
};

/** An agent's queue settings and the install stop, as the runner reads them. */
interface TodoQueueLimits {
  /** Whether a person stopped every queue on this install. */
  allStopped(): boolean;
  /** One agent's settings: on or off, and how many of its to-do turns may run at once. */
  settings(agentId: string): { enabled: boolean; target: number };
}

/** What the turns are built from. */
export interface TodoTurnsDeps {
  /** The DorkOS database (`todo_turns`). */
  readonly db: Db;
  /** Read a to-do's current row. */
  readTodo(id: string): TodoRow | undefined;
  /**
   * Settle where and how the turn runs (its chat, its card, its level); resolves with the turn to
   * start, or rejects.
   */
  prepare(request: TodoTurnLaunch): Promise<PreparedTodo>;
  /** Save the turn's wake (the run record's `wakeChat`), inside the write that counts the turn. */
  wake(request: WakeRequest): boolean;
  /** Whether a started turn's run is still live (the run record), by its ledger row's id. */
  turnLive(turnId: string): boolean;
  /** The agent's queue settings and the install stop. */
  readonly limits: TodoQueueLimits;
  /** Whether an agent is paused. */
  isPaused(agentId: string): boolean;
  /**
   * The rooms' shared turn budget for a charge: `false` when the install's agent-to-agent limit is
   * spent this hour. Answers `true` without counting when those limits are off.
   */
  sharedBudget(chargedTo: string): boolean;
  /**
   * The source message's text, read by the server from the room, and only when the agent running
   * the turn is a member of that room. Undefined otherwise.
   */
  readSource(entryId: string, agentId: string): TodoSourceText | undefined;
  /** The clock (tests pin it). */
  readonly now?: () => Date;
}

/** What happened when a to-do asked for a turn. */
export type TodoTurnOutcome =
  | { readonly status: 'started'; readonly sessionId: string }
  | { readonly status: 'queued' }
  | { readonly status: 'retry'; readonly reason: string }
  | { readonly status: 'held'; readonly reason: string }
  | { readonly status: 'none'; readonly reason: string };

/** A hold on every to-do of one agent. */
type AgentHold = 'stopped' | 'paused' | 'off';

/** One waiting row the runner may try, with its to-do as it read it to order them. */
interface Candidate {
  readonly todo: TodoRow;
  readonly turn: TodoTurnRow;
}

/**
 * The To-dos list's order for one agent (`listTodoRows`, sorted by rank): its own order first
 * (unranked last), then soonest due (no date last), then newest.
 */
function byListOrder(a: TodoRow, b: TodoRow): number {
  return (
    (a.rank ?? '￿').localeCompare(b.rank ?? '￿') ||
    (a.dueAt ?? '￿').localeCompare(b.dueAt ?? '￿') ||
    b.createdAt.localeCompare(a.createdAt)
  );
}

/** An error's message, for a log line. */
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Whether a to-do still reads the same in everything its turn's words and bounds come from. */
function samePrompt(a: TodoRow, b: TodoRow): boolean {
  return (
    a.what === b.what &&
    a.notes === b.notes &&
    a.brief === b.brief &&
    a.folder === b.folder &&
    a.authority === b.authority &&
    a.authorityMarks === b.authorityMarks &&
    a.sourceRoomEntryId === b.sourceRoomEntryId &&
    a.titleFromSource === b.titleFromSource &&
    a.chainDepth === b.chainDepth
  );
}

/** Settle within `ms`, or reject: one stuck launch must not stop every agent's to-dos. */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000}s`)), ms);
    timer.unref?.();
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Starts, queues and holds to-do turns. */
export class TodoTurns {
  private readonly now: () => Date;
  private readonly ledger: TodoTurnLedger;
  /** Each to-do's waiting requests, each told what the pass that tried it came to. */
  private readonly outcomes = new Map<string, Set<{ outcome?: TodoTurnOutcome }>>();
  private running: Promise<void> | null = null;
  private next: Promise<void> | null = null;

  /**
   * Build the turns.
   *
   * @param deps - The database, the launcher and the lookups.
   */
  constructor(private readonly deps: TodoTurnsDeps) {
    this.now = deps.now ?? (() => new Date());
    this.ledger = new TodoTurnLedger({ db: deps.db, now: this.now, turnLive: deps.turnLive });
  }

  /**
   * A to-do now asks an agent to act: queue its turn, run a pass, and say what became of it.
   *
   * @param row - The stored to-do, as it now stands.
   * @param chargedTo - Whose spend the turn counts against: the acting agent, `outsider:<id>`, or
   *   null for the person who owns this DorkOS.
   */
  async request(row: TodoRow, chargedTo: string | null): Promise<TodoTurnOutcome> {
    const decision = todoTurnDecision(row);
    if (decision.kind === 'none') return { status: 'none', reason: decision.reason };
    const agentId = row.agentId!;
    if (decision.kind === 'hold') {
      this.ledger.wait(row, agentId, chargedTo, { status: 'held', reason: HELD_DEPTH });
      return { status: 'held', reason: 'depth' };
    }
    const asked: { outcome?: TodoTurnOutcome } = {};
    const waiting = this.outcomes.get(row.id) ?? new Set();
    this.outcomes.set(row.id, waiting.add(asked));
    try {
      this.ledger.wait(row, agentId, chargedTo, { status: 'retry', reason: WAITING_FOR_A_SLOT });
      await this.pump();
    } finally {
      waiting.delete(asked);
      if (waiting.size === 0) this.outcomes.delete(row.id);
    }
    return asked.outcome ?? { status: 'retry', reason: WAITING_FOR_A_SLOT };
  }

  /**
   * Run a pass: start each agent's next waiting to-dos while it has free slots. Passes never
   * overlap, and one asked for during another runs right after it, so nothing asked is lost.
   * Called on every request, when a run ends, when an agent resumes, when queue settings or the
   * install stop change, and on a timer.
   */
  pump(): Promise<void> {
    if (!this.running) {
      this.running = this.pass().finally(() => {
        this.running = null;
      });
      return this.running;
    }
    this.next ??= this.running.then(() => {
      this.next = null;
      return this.pump();
    });
    return this.next;
  }

  /**
   * The chain a to-do made from a chat continues (`todoParentOf`).
   *
   * @param sessionId - The calling chat.
   * @param readTodo - Read a to-do's current row.
   */
  parentOf(
    sessionId: string,
    readTodo: (id: string) => TodoRow | undefined
  ): TodoParent | undefined {
    return todoParentOf(this.deps.db, sessionId, readTodo);
  }

  /**
   * The chat a to-do's latest started turn ran in, for its card's "Show work"; null before one.
   *
   * @param todoId - The to-do.
   */
  lastSessionOf(todoId: string): string | null {
    return this.ledger.lastSessionOf(todoId);
  }

  /**
   * Where each open to-do's run stands, for its list row: every hold read now, never carried
   * from when its row was written.
   *
   * @param todos - The stored to-dos a list page holds.
   * @returns Each to-do's run, by id; a closed one or a person's own is left out.
   */
  runsOf(todos: readonly TodoRow[]): Map<string, TodoRun> {
    const facts = this.ledger.factsOf(todos.map((todo) => todo.id));
    return todoRunsOf(todos, facts, (agentId) => this.holdOf(agentId), this.now());
  }

  /**
   * What holds every to-do of an agent right now, read at the moment it is asked.
   *
   * @param agentId - The agent.
   */
  holdOf(agentId: string): AgentHold | undefined {
    if (this.deps.limits.allStopped()) return 'stopped';
    if (this.deps.isPaused(agentId)) return 'paused';
    if (!this.deps.limits.settings(agentId).enabled) return 'off';
    return undefined;
  }

  /** One pass. It never rejects: a failure leaves every to-do waiting for the next. */
  private async pass(): Promise<void> {
    const byAgent = new Map<string, TodoTurnRow[]>();
    try {
      for (const turn of this.ledger.tryable()) {
        byAgent.set(turn.agentId, [...(byAgent.get(turn.agentId) ?? []), turn]);
      }
    } catch (err) {
      logger.warn('[todos] the to-do turn ledger could not be read', { error: errorText(err) });
      return;
    }
    for (const [agentId, rows] of byAgent) {
      try {
        await this.passAgent(agentId, rows);
      } catch (err) {
        // Its to-dos keep waiting: whatever failed rolled back with the write that would start one.
        logger.warn('[todos] a to-do turn pass failed for an agent', {
          agentId,
          error: errorText(err),
        });
      }
    }
  }

  /** Start one agent's next to-dos, in list order, while it has a free slot. */
  private async passAgent(agentId: string, rows: readonly TodoTurnRow[]): Promise<void> {
    const candidates = this.candidates(agentId, rows);
    const hold = this.holdOf(agentId);
    if (hold) {
      for (const { todo, turn } of candidates) this.hold(todo, turn.chargedTo, hold);
      return;
    }
    for (const candidate of candidates) {
      // Counted afresh each time: a turn just started is live until its run ends.
      if (this.ledger.liveOf(agentId) >= this.deps.limits.settings(agentId).target) break;
      const outcome = await this.attempt(candidate.turn);
      this.tell(candidate.todo.id, outcome);
    }
  }

  /**
   * One agent's waiting to-dos, in the To-dos list's order. A to-do closed, gone or given to
   * someone else since no longer asks for a turn, so its waiting row goes.
   */
  private candidates(agentId: string, rows: readonly TodoTurnRow[]): Candidate[] {
    const candidates: Candidate[] = [];
    for (const turn of rows) {
      const todo = this.deps.readTodo(turn.todoId);
      if (!todo || todo.agentId !== agentId || todo.state !== 'open') {
        this.ledger.take(turn.id);
        continue;
      }
      candidates.push({ todo, turn });
    }
    return candidates.sort((a, b) => byListOrder(a.todo, b.todo));
  }

  /**
   * Try one waiting row, the to-do and every rule read again now: whatever held it before decides
   * nothing. A row a newer request replaced meanwhile is that request's to try.
   */
  private async attempt(turn: TodoTurnRow): Promise<TodoTurnOutcome> {
    if (!this.ledger.stillWaiting(turn.id)) return { status: 'none', reason: 'superseded' };
    const todo = this.deps.readTodo(turn.todoId);
    const decision = todo ? todoTurnDecision(todo) : undefined;
    if (!todo || !decision || decision.kind === 'none' || todo.agentId !== turn.agentId) {
      this.ledger.take(turn.id);
      return { status: 'none', reason: decision?.kind === 'none' ? decision.reason : 'gone' };
    }
    const { agentId, chargedTo } = turn;
    if (decision.kind === 'hold') {
      this.ledger.wait(todo, agentId, chargedTo, { status: 'held', reason: HELD_DEPTH });
      return { status: 'held', reason: 'depth' };
    }
    if (this.ledger.todoLive(todo.id)) {
      this.ledger.wait(todo, agentId, chargedTo, { status: 'retry', reason: LAST_RUN_LIVE });
      return { status: 'retry', reason: LAST_RUN_LIVE };
    }
    return this.blocked(todo, turn) ?? this.start(todo, turn);
  }

  /**
   * What stops a to-do starting right now, written on its row, or undefined: a hold on its agent,
   * then Security's daily guard for a charged turn. Asked before the launch and again in the write
   * that starts it, so a stop set while the launch was settled still holds.
   */
  private blocked(todo: TodoRow, turn: TodoTurnRow): TodoTurnOutcome | undefined {
    const hold = this.holdOf(turn.agentId);
    if (hold) return this.hold(todo, turn.chargedTo, hold);
    if (
      turn.chargedTo !== null &&
      this.ledger.startedToday(turn.chargedTo) >= TODO_TURNS_PER_ASSIGNER_PER_DAY
    ) {
      this.ledger.wait(todo, turn.agentId, turn.chargedTo, {
        status: 'queued',
        reason: DAILY_GUARD,
      });
      return { status: 'queued' };
    }
    return undefined;
  }

  /** Hold one to-do for a reason that holds its whole agent, kept visible on its row. */
  private hold(todo: TodoRow, chargedTo: string | null, reason: AgentHold): TodoTurnOutcome {
    this.ledger.wait(todo, todo.agentId!, chargedTo, { status: 'held', reason });
    const outcome = { status: 'held', reason } as const;
    this.tell(todo.id, outcome);
    return outcome;
  }

  /** Keep what a pass came to for a to-do a request waits on; nobody else asks. */
  private tell(todoId: string, outcome: TodoTurnOutcome): void {
    for (const asked of this.outcomes.get(todoId) ?? []) asked.outcome = outcome;
  }

  /** Start the turn at the to-do's stored power, counted against its charge. */
  private async start(row: TodoRow, turn: TodoTurnRow): Promise<TodoTurnOutcome> {
    const { agentId } = turn;
    const power = todoTurnPower(row);
    const source = row.sourceRoomEntryId
      ? this.deps.readSource(row.sourceRoomEntryId, agentId)
      : undefined;
    let prepared: PreparedTodo;
    try {
      prepared = await withTimeout(
        this.deps.prepare({
          todoId: row.id,
          agentId,
          content: buildTodoTurnPrompt(row, source),
          ...(row.folder ? { folder: row.folder } : {}),
          permissionCeiling: power.ceiling,
          carriedMarks: power.carriedMarks,
          inDirectChat: todoRunsInDirectChat(row),
          cardForPerson: row.assignedByKind === 'person',
        }),
        PREPARE_TIMEOUT_MS
      );
    } catch (err) {
      return this.notStarted(row, turn, err);
    }
    return this.commitStart(row, turn, prepared);
  }

  /** Not started, so not counted: it waits with the reason, and is tried again after a while. */
  private notStarted(row: TodoRow, turn: TodoTurnRow, err: unknown): TodoTurnOutcome {
    const message = errorText(err);
    logger.warn('[todos] a to-do turn did not start', { todoId: row.id, error: message });
    if (!this.ledger.stillWaiting(turn.id)) return { status: 'none', reason: 'superseded' };
    const reason = `${LAUNCH_FAILED}: ${message}`.slice(0, 300);
    this.ledger.wait(row, turn.agentId, turn.chargedTo, { status: 'retry', reason });
    return { status: 'retry', reason: LAUNCH_FAILED };
  }

  /**
   * Take the waiting row, write the started row and its wake, in one transaction. Every rule is
   * read again here: the to-do, a hold and the daily guard may have changed while the launch was
   * settled. The rooms' budget is spent only here, for a turn that starts.
   */
  private commitStart(row: TodoRow, turn: TodoTurnRow, prepared: PreparedTodo): TodoTurnOutcome {
    const { agentId, chargedTo } = turn;
    const { reserveChat, chatSeat, ...start } = prepared;
    const outcome = this.deps.db.transaction((tx): TodoTurnOutcome => {
      // Its waiting row is its claim: gone means a newer request replaced it, and that one runs.
      if (!this.ledger.stillWaiting(turn.id))
        return { status: 'none' as const, reason: 'superseded' };
      const current = this.deps.readTodo(row.id);
      if (current?.state !== 'open' || current.agentId !== agentId) {
        this.ledger.take(turn.id);
        return { status: 'none' as const, reason: 'changed' };
      }
      // Its words, its bounds or its agent's place changed while the launch was settled: the next
      // pass builds it again.
      if (!samePrompt(current, row) || chatSeat?.stillHolds() === false)
        return { status: 'retry' as const, reason: 'changed' };
      const blocked = this.blocked(current, turn);
      if (blocked) return blocked;
      if (chargedTo !== null && !this.deps.sharedBudget(chargedTo)) {
        this.ledger.wait(row, agentId, chargedTo, { status: 'retry', reason: ROOMS_BUDGET });
        return { status: 'retry' as const, reason: ROOMS_BUDGET };
      }
      // Its agent moved to another computer: its seat takes a new chat there in this same write.
      let sessionId: string | null;
      try {
        sessionId = chatSeat ? chatSeat.take() : start.sessionId;
      } catch (err) {
        return this.notStarted(row, turn, err);
      }
      if (sessionId === null) return { status: 'retry' as const, reason: 'changed' };
      if (!this.ledger.take(turn.id)) throw new Error('the to-do’s waiting row went');
      const started = this.ledger.record(row.id, agentId, chargedTo, {
        status: 'started',
        reason: null,
        sessionId,
      });
      // Its chat's record takes where the to-do's words came from, before the turn reads them.
      passWriterRecord(row.id, sessionId);
      // `chat-message` is the origin whose turns a ceiling read at launch holds (DOR-3088).
      const saved = this.deps.wake({
        sourceKind: 'todo',
        eventId: started.id,
        start: { ...start, sessionId, origin: { kind: 'chat-message' } },
      });
      // No wake, no turn: roll back, so the to-do keeps waiting rather than counting as started.
      if (!saved) throw new Error('the to-do turn’s wake was not saved');
      reserveChat?.(tx, started);
      return { status: 'started' as const, sessionId };
    });
    if (outcome.status === 'started') chatSeat?.taken();
    return outcome;
  }
}
