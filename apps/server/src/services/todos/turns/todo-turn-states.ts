/**
 * Where each open to-do's run stands, in the words its To-dos list shows (DOR-5705): running,
 * waiting its turn, held, ran, the agent's own, or never started, each with why.
 *
 * A waiting row keeps the reason the last pass that tried it wrote, and a pass stops trying once
 * the agent's slots are full. So what holds the whole agent (the install stop, a pause, its to-dos
 * off) and Security's daily guard are read again at the moment the list is read, never taken from
 * the row: a resumed agent's waiting to-dos never read "paused" for hours.
 *
 * @module services/todos/turns/todo-turn-states
 */
import type { TodoRow, TodoTurnRow } from '@dorkos/db';
import type { TodoRun, TodoRunReason } from '@dorkos/shared/todo-promise-schemas';
import { todoTurnDecision } from '../todo-turn-power.js';
import {
  DAILY_GUARD,
  HELD_DEPTH,
  LAST_RUN_LIVE,
  LAUNCH_FAILED,
  ROOMS_BUDGET,
} from './todo-turn-ledger.js';

/** What holds every to-do of one agent right now, read when the list is read. */
export type AgentHoldNow = 'stopped' | 'paused' | 'off';

/** A waiting row, as much of it as the list reads. */
export type WaitingRow = Pick<TodoTurnRow, 'status' | 'reason' | 'day'>;

/** One to-do's rows in the ledger, as much as its list row needs. */
export interface TodoLedgerFacts {
  /** Its waiting row, when it has one. */
  readonly waiting?: WaitingRow;
  /** Whether one of its runs is live. */
  readonly live: boolean;
  /** Whether a run of it ever started. */
  readonly ranBefore: boolean;
}

/** A to-do the ledger has no row for. */
const NO_ROWS: TodoLedgerFacts = { live: false, ranBefore: false };

/** What is true right now, beside the rows. */
export interface TurnStatesNow {
  /** What holds the agent now, or undefined. */
  readonly hold: AgentHoldNow | undefined;
  /** Today, `YYYY-MM-DD` in UTC: a daily-guard wait from an earlier day is over. */
  readonly today: string;
}

/**
 * One waiting row, in the list's words, read against what is true now.
 *
 * @param row - A waiting row (`retry`, `queued` or `held`).
 * @param now - The agent's hold and today's date.
 */
export function waitingRun(row: WaitingRow, now: TurnStatesNow): TodoRun {
  const reason = row.reason ?? '';
  // Only a person lifts a chain too deep, so it reads held whatever else holds.
  if (row.status === 'held' && reason === HELD_DEPTH) return { state: 'held', reason: 'depth' };
  if (now.hold) return { state: 'held', reason: now.hold };
  return { state: 'waiting', reason: waitingReason(row, reason, now.today) };
}

/** Why a row waits when nothing holds its agent. */
function waitingReason(row: WaitingRow, reason: string, today: string): TodoRunReason {
  const dailyGuard = row.status === 'queued' || reason === DAILY_GUARD;
  if (dailyGuard) return row.day >= today ? 'tomorrow' : 'slot';
  if (reason === LAST_RUN_LIVE) return 'last-run';
  if (reason === ROOMS_BUDGET || reason.startsWith(LAUNCH_FAILED)) return 'retry';
  // Waiting for a slot, or an agent hold that has since lifted: it waits its turn.
  return 'slot';
}

/**
 * Where one to-do's run stands, or null for one that is closed or a person's own.
 *
 * @param todo - The stored to-do.
 * @param facts - Its rows in the ledger.
 * @param now - Its agent's hold and today's date, read now.
 */
export function todoRunOf(
  todo: TodoRow,
  facts: TodoLedgerFacts,
  now: TurnStatesNow
): TodoRun | null {
  const decision = todoTurnDecision(todo);
  if (decision.kind === 'none') {
    return decision.reason === 'self-assigned' ? { state: 'own', reason: null } : null;
  }
  // A to-do asked for again while its run goes on reads as running: that is what it is doing.
  if (facts.live) return { state: 'running', reason: null };
  if (facts.waiting) return waitingRun(facts.waiting, now);
  if (facts.ranBefore) return { state: 'ran', reason: null };
  return { state: 'not-started', reason: null };
}

/**
 * Where each of a page's open to-dos stands, by id: each agent's hold read once, now.
 *
 * @param todos - The stored to-dos a list page holds.
 * @param facts - Their rows in the ledger, by id.
 * @param holdOf - What holds an agent's to-dos right now.
 * @param at - Now.
 */
export function todoRunsOf(
  todos: readonly TodoRow[],
  facts: ReadonlyMap<string, TodoLedgerFacts>,
  holdOf: (agentId: string) => AgentHoldNow | undefined,
  at: Date
): Map<string, TodoRun> {
  const today = at.toISOString().slice(0, 10);
  const holds = new Map<string, AgentHoldNow | undefined>();
  const runs = new Map<string, TodoRun>();
  for (const todo of todos) {
    if (!todo.agentId) continue;
    if (!holds.has(todo.agentId)) holds.set(todo.agentId, holdOf(todo.agentId));
    const hold = holds.get(todo.agentId);
    const run = todoRunOf(todo, facts.get(todo.id) ?? NO_ROWS, { hold, today });
    if (run) runs.set(todo.id, run);
  }
  return runs;
}
