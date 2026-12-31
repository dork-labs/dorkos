/**
 * To-dos: what an agent promised, to whom, by when (spec `heartbeats` §12,
 * canon PROACTIVE-AGENTS §5.5).
 *
 * One service behind the three capabilities and the three routes, so the rules
 * hold whichever way a change arrives:
 *
 * - An agent records its own promises only. A person may add one for any agent.
 * - Only the agent that promised, or a person, may change one. Another agent may
 *   read it but never close or reopen it (`NOT_YOURS`).
 * - A due date is never in the past when it is set (`PAST_DUE`).
 * - Overdue is computed on every read (`open` and due in the past), never stored.
 * - Every change is an audit row (`todo.created|kept|missed|dropped|moved|reopened|noted`),
 *   readable by everyone in the space.
 * - Before a promise is due, observers hear `todo.due` to start it, once per due date
 *   (`due_notified_at`), and with a size guess once more partway to check in
 *   (`checkin_notified_at`). A promise still open at its due time plus a short grace is marked
 *   `missed`. One found late (a restart, a computer that slept) is woken now and keeps its grace
 *   from that wake (`todo-wake-plan.ts`, DOR-3034).
 *
 * ## Wakes before anyone listens
 *
 * The heartbeat runner (DOR-2788 PR 3) subscribes after boot, so a wake that fires while nobody is
 * subscribed (startup finds promises already due) is queued in memory and delivered to the FIRST
 * `observe()` call. A queued wake lost to a restart before anyone subscribed is not repeated,
 * because `due_notified_at` was already set; the missed mark still lands after the grace.
 *
 * @module services/todos/todo-promise-service
 */
import { ulid } from 'ulidx';
import type { TodoRow } from '@dorkos/db';
import type { TodoPromise, TodoState } from '@dorkos/shared/todo-promise-schemas';
import type { AuditChange } from '@dorkos/shared/audit-schemas';
import { recordAudit } from '../record/audit/audit-trail.js';
import { runOutsideAuditScope } from '../record/audit/audit-context.js';
import { TodoDueTimers, timedTodo } from './timing/todo-due-timers.js';
import { TodoWakeHub } from './timing/todo-wake-hub.js';
import {
  CLOSE_ACTION,
  speaksAsPerson,
  TodoPromiseError,
  type NewTodoPromise,
  type TodoPromiseActor,
  type TodoPromiseChange,
  type TodoPromiseDueEvent,
  type TodoPromiseObserver,
  type LastTodoWake,
} from './todo-promise-types.js';

export {
  TodoPromiseError,
  type NewTodoPromise,
  type TodoPromiseActor,
  type TodoPromiseChange,
  type TodoPromiseDueEvent,
  type TodoPromiseObserver,
  type LastTodoWake,
} from './todo-promise-types.js';
import { keepWriterRecord, passWriterRecord, withWordMarks, writerOf } from './todo-word-marks.js';
import { TODO_ESTIMATES, wakeMoments } from './timing/todo-wake-plan.js';
import {
  TODO_LIST_LIMIT,
  type AgentTodoRow,
  type TodoPromiseFilter,
  type TodoPromisePatch,
  type TodoPromiseStore,
} from './todo-promise-store.js';
import {
  agentWordsMarks,
  authorityOf,
  floorAfter,
  lowerAuthority,
  ownWordsAuthority,
  readAuthority,
  readAuthorityMarks,
  writeAuthority,
  writeAuthorityMarks,
  type WritableTodoAuthority,
} from './todo-authority.js';
import type { TurnPermissionBound, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { todoTurnPower } from './todo-turn-power.js';
import { requireMayGiveAgentWork } from './todo-policy.js';
import { isLateMove, nextDueHistory } from './timing/due-history.js';
import { readingOrder, toTodoPromise } from './todo-promise-view.js';
import {
  hasMarks,
  mergeMarks,
  NO_MARKS,
  parseStoredMarks,
  type TurnMarks,
} from '../core/turn-power/turn-marks.js';

/**
 * Who a person-made to-do names as its assigner. This DorkOS has one owner, and the
 * person routes vouch only for them; to-dos from other people name their own account (DOR-3088).
 */
export const PERSON_ASSIGNER = 'owner';

/** How far in the past a new due date may be, for clock skew between devices. */
export const TODO_DUE_SKEW_MS = 60 * 1000;

/**
 * Whether a row is an agent's own promise, made by that agent for itself: the only kind DorkOS
 * marks `missed`. A to-do somebody else gave stays open past its date (DOR-3088).
 *
 * @param row - The stored row.
 */
export function isOwnPromise(
  row: Pick<TodoRow, 'agentId' | 'assignedByKind' | 'assignedBy'>
): boolean {
  return row.agentId !== null && row.assignedByKind === 'agent' && row.assignedBy === row.agentId;
}

/** What the service is built from. */
export interface TodoPromiseServiceDeps {
  /** The table. */
  store: TodoPromiseStore;
  /** The clock (tests pin it). Defaults to the system clock. */
  now?: () => Date;
}

/** Normalize an ISO date-time to UTC `Z` form, so stored dates sort and compare alike. */
function normalizeIso(value: string): string {
  return new Date(value).toISOString();
}

/** Records, reads and watches to-dos. */
export class TodoPromiseService {
  private readonly store: TodoPromiseStore;
  private readonly now: () => Date;
  private readonly hub = new TodoWakeHub();
  private readonly timers: TodoDueTimers;

  /**
   * Build the service. Call {@link start} to arm the due timers.
   *
   * @param deps - The store and the clock.
   */
  constructor(deps: TodoPromiseServiceDeps) {
    this.store = deps.store;
    this.now = deps.now ?? (() => new Date());
    // Both callbacks run outside whatever audit scope armed the timer: a timer
    // keeps the async context it was created in, and the person or agent whose
    // call set the date is not who marks a promise missed. With no scope,
    // `recordAudit` names DorkOS.
    this.timers = new TodoDueTimers({
      now: () => this.now().getTime(),
      onDue: (id) => runOutsideAuditScope(() => this.handleDue(id)),
      onCheckin: (id) => runOutsideAuditScope(() => this.handleCheckin(id)),
      onMissed: (id) => runOutsideAuditScope(() => this.handleMissed(id)),
    });
  }

  /** Arm one timer per open to-do with a due date, from the table. */
  start(): void {
    const rows = this.store.openWithDueDate();
    this.timers.rebuild(rows.map((row) => timedTodo(row)!));
  }

  /**
   * Arm or clear one row's due timer after something else changed it (the to-dos service). A
   * to-do a person owns has no agent to wake, so its timer is cleared.
   *
   * @param id - The row id.
   */
  track(id: string): void {
    const row = this.store.get(id);
    if (row) this.arm(row);
    else this.timers.clear(id);
  }

  /**
   * The last wake for a promise's current date, for the beat it woke (DOR-3034): which one, when
   * (so every wake reads as new to the beat), and whether a person's Not yet caused it.
   *
   * @param id - The row id.
   * @returns The wake, or null before the first one.
   */
  lastWakeOf(id: string): LastTodoWake | null {
    const row = this.store.get(id);
    if (!row || row.state !== 'open') return null;
    const notYet = row.confirmState === 'not-yet';
    if (row.checkinNotifiedAt) return { phase: 'checkin', at: row.checkinNotifiedAt, notYet };
    return row.dueNotifiedAt ? { phase: 'start', at: row.dueNotifiedAt, notYet } : null;
  }

  /**
   * Wake a promise's agent now, whatever its date: a person said it is not done yet (DOR-3034).
   * The wake counts as its start, so its grace runs from now and later wakes follow the plan.
   *
   * @param id - The row id.
   */
  wakeNow(id: string): void {
    const row = this.store.get(id);
    if (!row || row.state !== 'open') return;
    this.arm(row);
    this.wake(row, 'start');
  }

  /** Disarm every timer. */
  stop(): void {
    this.timers.stop();
  }

  /**
   * Listen for to-dos coming due. The first observer also receives every
   * wake that fired while nobody was listening (startup).
   *
   * @param fn - Called with each `todo.due` event.
   * @returns A function that stops listening.
   */
  observe(fn: TodoPromiseObserver): () => void {
    return this.hub.observe(fn);
  }

  /**
   * To-dos matching the filter: every open one (soonest due first), then
   * closed ones, most recently closed first, up to `limit` rows in all.
   *
   * @param filter - Which ones. Anyone may read every agent's list.
   * @param limit - How many rows in all, at most; open ones are never cut.
   */
  list(filter: TodoPromiseFilter = {}, limit = TODO_LIST_LIMIT): TodoPromise[] {
    const now = this.now().getTime();
    return this.store
      .list(filter, limit)
      .map((row) => toTodoPromise(row, now))
      .sort(readingOrder);
  }

  /**
   * Every mark an agent's open promises were made under (DOR-3036): what a beat that reads them
   * carries. None when no open promise was made in a marked turn.
   *
   * @param agentId - The agent.
   */
  openMarks(agentId: string): TurnMarks {
    return this.store
      .list({ agentId, state: 'open' }, TODO_LIST_LIMIT)
      .flatMap((row) => [parseStoredMarks(row.originMarks), readAuthorityMarks(row.authorityMarks)])
      .reduce(mergeMarks, NO_MARKS);
  }

  /**
   * Copy to a chat where the words of the agent's open promises and to-dos came from, for the beat
   * that reads them there. A record only: it marks nothing.
   *
   * @param agentId - The agent.
   * @param chat - The chat its beat runs in.
   */
  passOpenWords(agentId: string, chat: string): void {
    for (const row of this.store.list({ agentId, state: 'open' }, TODO_LIST_LIMIT)) {
      passWriterRecord(row.id, chat);
    }
  }

  /**
   * Every bound the agent's open to-dos carry (DOR-3088, Security's Must 4): a beat
   * that reads them, and the due wake that starts one, run no stronger than the lowest of them.
   * Undefined when every open one is the agent's own or a person's.
   *
   * @param agentId - The agent.
   */
  openCeiling(agentId: string): TurnPermissionCeiling | undefined {
    const bounds = this.store.list({ agentId, state: 'open' }, TODO_LIST_LIMIT).flatMap((row) => {
      const { ceiling } = todoTurnPower(row);
      if (ceiling === undefined) return [];
      return Array.isArray(ceiling)
        ? (ceiling as TurnPermissionBound[])
        : [ceiling as TurnPermissionBound];
    });
    return bounds.length === 0 ? undefined : bounds;
  }

  /**
   * One to-do, or undefined.
   *
   * @param id - The to-do id.
   */
  get(id: string): TodoPromise | undefined {
    const row = this.store.get(id);
    return row ? toTodoPromise(row, this.now().getTime()) : undefined;
  }

  /**
   * Record a promise for an agent. An agent's create door must also call
   * `announceTodoMadeInChat`, or the work graph misses its link (DOR-5266).
   *
   * The caller decides whose it is: the capability passes the calling agent's
   * own id, the route the agent a person picked. Who made it decides the power it
   * carries: an agent's own promise carries `self` and its turn's marks, and only a
   * caller that names a person gets `person`. Left out, it is the agent's own.
   *
   * @param agentId - The Mesh id of the agent that promised.
   * @param input - What, to whom, by when, and where it was made.
   * @param assigner - Who made it: the agent itself (the default), or a person (`person`
   *   authority only when proven, or at this computer with no owner account: {@link speaksAsPerson}).
   * @throws {TodoPromiseError} `PAST_DUE` when the due date has passed, or `HELD_DEVICE` from a
   *   held network device.
   */
  create(
    agentId: string,
    input: NewTodoPromise,
    assigner: TodoPromiseActor = { kind: 'agent', agentId }
  ): TodoPromise {
    requireMayGiveAgentWork(assigner);
    if (assigner.kind === 'agent' && assigner.agentId !== agentId) {
      throw new TodoPromiseError('NOT_YOURS', 'An agent records only its own promises.');
    }
    const dueAt = input.dueAt ? this.futureDue(input.dueAt) : null;
    // The promise rule is decided here and handed on as `proven`: the shared `authorityOf` ignores
    // `ownerless` on purpose, since `/api/todos` keeps the stranger bound for it (DOR-3832).
    const own =
      assigner.kind === 'agent'
        ? {
            authority: ownWordsAuthority(input.originLevel),
            marks: agentWordsMarks(input.originLevel, input.originMarks ?? NO_MARKS),
          }
        : authorityOf({ kind: 'person', proven: speaksAsPerson(assigner) });
    const row: AgentTodoRow = {
      id: ulid(),
      agentId,
      toAccount: input.to ?? null,
      what: input.what,
      dueAt,
      originalDueAt: dueAt,
      scoreDueAt: dueAt,
      moveCount: 0,
      state: 'open',
      sourceSessionId: input.sourceSessionId ?? null,
      sourceRoomEntryId: input.sourceRoomEntryId ?? null,
      createdAt: this.now().toISOString(),
      dueNotifiedAt: null,
      estimateMinutes: input.estimate ? TODO_ESTIMATES[input.estimate] : null,
      dueSetAt: dueAt ? this.now().toISOString() : null,
      confirmState: null,
      delivered: null,
      checkinNotifiedAt: null,
      closedAt: null,
      note: null,
      originMarks:
        input.originMarks && hasMarks(input.originMarks) ? JSON.stringify(input.originMarks) : null,
      ownerAccount: null,
      assignedByKind: assigner.kind,
      assignedBy: assigner.kind === 'agent' ? assigner.agentId : PERSON_ASSIGNER,
      authority: writeAuthority(own.authority),
      authorityMarks: writeAuthorityMarks(own.marks),
      chainDepth: 0,
      chainAgents: '[]',
      titleFromSource: false,
      sourceAuthor: null,
      roomId: null,
      notes: null,
      rank: null,
      folder: null,
      brief: null,
    };
    this.store.insert(row);
    keepWriterRecord(row.id, writerOf(assigner, input.sourceSessionId));
    this.audit(row, 'todo.created', 'create', [
      { field: 'state', after: 'open' },
      ...(row.dueAt ? [{ field: 'dueAt', after: row.dueAt }] : []),
      ...(row.toAccount ? [{ field: 'to', after: row.toAccount }] : []),
    ]);
    this.arm(row);
    return toTodoPromise(row, this.now().getTime());
  }

  /**
   * Change a to-do: close it, move its date, or reopen it.
   *
   * @param actor - Who is changing it. Another agent is refused.
   * @param id - The to-do id.
   * @param change - The new state, and optionally a new due date and a note.
   * @throws {TodoPromiseError} `NOT_FOUND`, `NOT_YOURS`, `NOTHING_TO_CHANGE`, `PAST_DUE`, or
   *   `HELD_DEVICE` from a held network device: every promise is an agent's.
   */
  update(actor: TodoPromiseActor, id: string, change: TodoPromiseChange): TodoPromise {
    requireMayGiveAgentWork(actor);
    const row = this.store.get(id);
    if (!row) throw new TodoPromiseError('NOT_FOUND', 'No promise has that id.');
    if (actor.kind === 'agent' && actor.agentId !== row.agentId) {
      throw new TodoPromiseError(
        'NOT_YOURS',
        'That promise belongs to another agent. Only that agent or a person can change it.'
      );
    }
    if (change.from !== undefined && change.from !== row.state) {
      throw new TodoPromiseError(
        'CONFLICT',
        `That promise is ${row.state} now, not ${change.from}. Nothing changed.`
      );
    }
    if (change.state === 'missed' && !isOwnPromise(row)) {
      throw new TodoPromiseError(
        'NOTHING_TO_CHANGE',
        "Only an agent's own promise can be missed. Mark a to-do kept, or dropped with a note."
      );
    }
    // Dropping any to-do that isn't the agent's own promise needs a note from an agent, saying why
    // it declines. The person (`speaksAsPerson`) needs none, whoever gave it (DOR-3832); a caller
    // that can't vouch for being the person still writes one.
    if (
      change.state === 'dropped' &&
      !isOwnPromise(row) &&
      !change.note?.trim() &&
      !(actor.kind === 'person' && speaksAsPerson(actor))
    ) {
      throw new TodoPromiseError('NOTHING_TO_CHANGE', 'Say why in a note when declining a to-do.');
    }
    const result = this.dispatch(row, change);
    // On an agent's own promise only a change of state reaches what the next wake acts on. On a
    // to-do somebody gave, every change counts: no edit may keep `person` without proof.
    if (!isOwnPromise(row) || change.state !== row.state) this.lowerFloor(row, actor);
    // Words written on an agent's own promise keep their marks, whatever its state does; its power
    // stays (Security, DOR-4666). Re-read, so the floor just written above is not undone.
    if (isOwnPromise(row) && (change.note !== undefined || change.delivered !== undefined)) {
      this.lowerFloor(this.store.get(row.id) ?? row, actor, true);
    }
    return result;
  }

  /** Apply one change to a row, by the state it asks for. */
  private dispatch(row: AgentTodoRow, change: TodoPromiseChange): TodoPromise {
    if (change.state === 'open') {
      return row.state === 'open' ? this.move(row, change) : this.reopen(row, change);
    }
    if (change.dueAt !== undefined) {
      throw new TodoPromiseError(
        'NOTHING_TO_CHANGE',
        'A new due date applies only with state open. Leave dueAt out to close it.'
      );
    }
    if (change.delivered !== undefined && change.state !== 'kept') {
      throw new TodoPromiseError(
        'NOTHING_TO_CHANGE',
        'A delivered link goes only with state kept.'
      );
    }
    if (change.state === row.state) {
      // A link added to a promise already kept is saved, so it can be given after the fact.
      if (change.note !== undefined || change.delivered !== undefined) {
        return this.saveNote(row, change.note, change.delivered);
      }
      throw new TodoPromiseError('NOTHING_TO_CHANGE', `That promise is already ${row.state}.`);
    }
    return this.close(row, change.state, change.note, change.delivered);
  }

  /**
   * Lower the row's authority to the lowest of everyone who has changed its state (Security's
   * Must 3), and audit the power applied when it moves.
   *
   * An agent's own promise is the agent's own words whoever closes or reopens it: the agent's own
   * change holds it to its turn's level and marks, and a person's change (proven or not) leaves it
   * alone, since no words of theirs reach the wake. Any other row counts every actor at their own
   * authority, and a person counts as `person` only with proof, or with no owner account to prove
   * (the same rule as adding one).
   *
   * `wordsOnly` (DOR-4666): words written on the row (a note, a delivered link) merge their marks
   * and leave its authority alone, a person's included (outside unless proven).
   */
  private lowerFloor(row: AgentTodoRow, actor: TodoPromiseActor, wordsOnly = false): void {
    if (isOwnPromise(row) && actor.kind === 'person' && !wordsOnly) return;
    keepWriterRecord(row.id, writerOf(actor));
    const floor = wordsOnly
      ? { authority: row.authority, authorityMarks: withWordMarks(row.authorityMarks, actor) }
      : actor.kind === 'agent' && isOwnPromise(row)
        ? {
            authority: writeAuthority(
              lowerAuthority(
                readAuthority(row.authority),
                ownWordsAuthority(actor.level)
              ) as WritableTodoAuthority
            ),
            authorityMarks: writeAuthorityMarks(
              mergeMarks(
                readAuthorityMarks(row.authorityMarks),
                agentWordsMarks(actor.level, actor.marks ?? NO_MARKS)
              )
            ),
          }
        : floorAfter(row, writerOf(actor));
    if (floor.authority === row.authority && floor.authorityMarks === row.authorityMarks) return;
    const updated = this.store.update(row.id, floor)!;
    this.audit(updated, 'todo.authority_lowered', 'modify', [
      { field: 'authority', before: row.authority, after: floor.authority },
      { field: 'authorityMarks', before: row.authorityMarks, after: floor.authorityMarks },
    ]);
  }

  /** A due date the caller set, normalized, or `PAST_DUE` when it has passed. */
  private futureDue(value: string): string {
    const due = Date.parse(value);
    if (Number.isNaN(due) || due < this.now().getTime() - TODO_DUE_SKEW_MS) {
      throw new TodoPromiseError('PAST_DUE', 'That due date has passed. Pick a time ahead.');
    }
    return normalizeIso(value);
  }

  /** Move an open promise's due date. A new date gets a new wake. */
  private move(row: AgentTodoRow, change: TodoPromiseChange): TodoPromise {
    const nextDue =
      change.dueAt === undefined ? row.dueAt : change.dueAt ? this.futureDue(change.dueAt) : null;
    if (nextDue === row.dueAt) {
      if (change.note !== undefined) return this.saveNote(row, change.note);
      throw new TodoPromiseError(
        'NOTHING_TO_CHANGE',
        'Nothing to change. Pass a new dueAt, or a state of kept, missed or dropped.'
      );
    }
    const now = this.now().getTime();
    const dueHistory = nextDueHistory(row, nextDue, now);
    const lateMove = isLateMove(row, now);
    const updated = this.store.update(row.id, {
      ...dueHistory,
      dueNotifiedAt: null,
      checkinNotifiedAt: null,
      dueSetAt: new Date(now).toISOString(),
      // A moved date is a new plan: a person's earlier Not yet is behind it.
      confirmState: null,
      ...(change.note !== undefined ? { note: change.note || null } : {}),
    })!;
    this.audit(
      updated,
      'todo.moved',
      'modify',
      [
        { field: 'dueAt', before: row.dueAt, after: nextDue },
        { field: 'lateMove', before: null, after: lateMove },
      ],
      change.note
    );
    this.arm(updated);
    return toTodoPromise(updated, now);
  }

  /**
   * Reopen a closed promise: with a new due date, or keeping the old one (the
   * app's Undo). An old date already past is due now: woken now if it never
   * was, and either way given a fresh grace rather than a missed mark the moment
   * it reopens.
   */
  private reopen(row: AgentTodoRow, change: TodoPromiseChange): TodoPromise {
    const dateMoves = change.dueAt !== undefined;
    const nextDue = dateMoves ? (change.dueAt ? this.futureDue(change.dueAt) : null) : row.dueAt;
    const now = this.now();
    const dueHistory = dateMoves
      ? nextDueHistory(row, nextDue, now.getTime())
      : {
          dueAt: row.dueAt,
          originalDueAt: row.originalDueAt,
          scoreDueAt: row.scoreDueAt,
          moveCount: row.moveCount,
        };
    const pastDue = nextDue !== null && Date.parse(nextDue) <= now.getTime();
    const patch: TodoPromisePatch = {
      state: 'open',
      closedAt: null,
      ...dueHistory,
      // An old date already woken about gets a fresh grace from now and no
      // second wake; one never woken about is woken now by the timer below.
      dueNotifiedAt: dateMoves
        ? null
        : pastDue && row.dueNotifiedAt
          ? now.toISOString()
          : row.dueNotifiedAt,
      // A new date owes a fresh check-in; the old date keeps whatever it had.
      ...(dateMoves ? { checkinNotifiedAt: null, dueSetAt: now.toISOString() } : {}),
      // A reopened promise is owed again: any ask to confirm it, and what was delivered, are over.
      confirmState: null,
      delivered: null,
      ...(change.note !== undefined ? { note: change.note || null } : {}),
    };
    const updated = this.store.update(row.id, patch)!;
    this.audit(
      updated,
      'todo.reopened',
      'modify',
      [
        { field: 'state', before: row.state, after: 'open' },
        ...(dateMoves
          ? [
              { field: 'dueAt', before: row.dueAt, after: nextDue },
              { field: 'lateMove', before: null, after: isLateMove(row, now.getTime()) },
            ]
          : []),
      ],
      change.note
    );
    this.arm(updated);
    return toTodoPromise(updated, now.getTime());
  }

  /** Save a note and nothing else, recorded as a change to the promise. */
  private saveNote(row: AgentTodoRow, note?: string, delivered?: string): TodoPromise {
    const updated = this.store.update(row.id, {
      ...(note !== undefined ? { note: note || null } : {}),
      ...(delivered !== undefined ? { delivered } : {}),
    })!;
    const fields = [...(note !== undefined ? ['note'] : []), ...(delivered ? ['delivered'] : [])];
    const change = (fields as ('note' | 'delivered')[]).map((field) => ({
      field,
      before: row[field],
      after: updated[field],
    }));
    this.audit(updated, 'todo.noted', 'modify', change, note);
    return toTodoPromise(updated, this.now().getTime());
  }

  /** Close a promise as kept, missed or dropped. */
  private close(
    row: AgentTodoRow,
    state: Exclude<TodoState, 'open'>,
    note: string | undefined,
    delivered?: string
  ): TodoPromise {
    const patch: TodoPromisePatch = {
      state,
      closedAt: this.now().toISOString(),
      ...(note !== undefined ? { note: note || null } : {}),
      ...(state === 'kept' && delivered ? { delivered } : {}),
      // Only a kept promise has something delivered, or an answer to wait for.
      ...(state !== 'kept' ? { confirmState: null, delivered: null } : {}),
    };
    const updated = this.store.update(row.id, patch)!;
    this.timers.clear(row.id);
    this.audit(
      updated,
      CLOSE_ACTION[state],
      'modify',
      [{ field: 'state', before: row.state, after: state }],
      note
    );
    return toTodoPromise(updated, this.now().getTime());
  }

  /** Arm (or clear) the timer for a row as it now stands. */
  private arm(row: AgentTodoRow): void {
    const todo = row.state === 'open' ? timedTodo(row) : null;
    if (todo) {
      this.timers.schedule(todo);
    } else {
      this.timers.clear(row.id);
    }
  }

  /** The start moment arrived: wake observers once for this due date, then wait for the next. */
  private handleDue(id: string): void {
    const row = this.store.get(id);
    if (!row || row.state !== 'open' || !row.dueAt) return;
    if (row.dueNotifiedAt) {
      this.arm(row);
      return;
    }
    const updated = this.store.update(id, { dueNotifiedAt: this.now().toISOString() })!;
    this.arm(updated);
    this.wake(updated, 'start');
  }

  /** Partway to the due time: wake observers once more to check in, then wait for the miss. */
  private handleCheckin(id: string): void {
    const row = this.store.get(id);
    if (!row || row.state !== 'open' || !row.dueAt) return;
    // A timer that slept through the due time owes no check-in: the miss comes next.
    if (row.checkinNotifiedAt || this.now().getTime() >= Date.parse(row.dueAt)) {
      this.arm(row);
      return;
    }
    const updated = this.store.update(id, { checkinNotifiedAt: this.now().toISOString() })!;
    this.arm(updated);
    this.wake(updated, 'checkin');
  }

  /** Hand one wake to the observers, or hold it for the first one. */
  private wake(row: AgentTodoRow, phase: TodoPromiseDueEvent['phase']): void {
    const event: TodoPromiseDueEvent = {
      type: 'todo.due',
      phase,
      todoPromise: toTodoPromise(row, this.now().getTime()),
    };
    this.hub.emit(event);
  }

  /** The due time plus its grace: mark it missed, if nobody kept it or moved the date. */
  private handleMissed(id: string): void {
    const row = this.store.get(id);
    if (!row || row.state !== 'open' || !row.dueAt || !row.dueNotifiedAt) return;
    // A to-do somebody gave stays open past its date; only an agent's own promise is missed.
    if (!isOwnPromise(row)) return;
    // A date moved since this timer was armed clears the wake and re-arms; only a promise still
    // open past its due time and grace (counted from a late wake, when it was late) is missed.
    if (wakeMoments(timedTodo(row)!).missedAt > this.now().getTime()) {
      this.arm(row);
      return;
    }
    this.close(row, 'missed', undefined);
  }

  /** Write the audit row for one change. The summary is the promise itself, nothing more. */
  private audit(
    row: AgentTodoRow,
    action: string,
    operation: 'create' | 'modify',
    change: AuditChange[],
    reason?: string
  ): void {
    recordAudit({
      action,
      operation,
      target: { type: 'todo', id: row.id, containerId: row.agentId },
      outcome: 'ok',
      change,
      ...(reason ? { reason } : {}),
      summary: row.what,
      visibility: 'space',
    });
  }
}
