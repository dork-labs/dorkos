/**
 * What a to-do row says about its run (DOR-5705): why it is or isn't starting.
 *
 * @module features/todos/lib/todo-run-labels
 */
import type { TodoRun, TodoRunReason } from '@dorkos/shared/todo-promise-schemas';

/** Why a to-do waits or is held, in a few words. */
const WHY: Record<TodoRunReason, string> = {
  slot: 'Waiting for a free slot',
  'last-run': 'Waiting for its last run to end',
  tomorrow: 'Waiting for its sender’s limit to reset',
  retry: 'Waiting to try again',
  stopped: "Held: every agent's to-dos are stopped",
  paused: 'Held: this agent is paused',
  // The same words as the switch that does it.
  off: 'Held: “Start to-dos on their own” is off',
  depth: 'Held: passed on too many times',
};

/** What a row says for a run with no reason to give. */
const PLAIN: Record<TodoRun['state'], string> = {
  running: 'Running',
  waiting: 'Waiting',
  held: 'Held',
  ran: 'Ran; waiting for an answer',
  own: 'Its own; worked on its heartbeat',
  'not-started': 'Not started',
};

/**
 * The words a row shows for where its to-do stands.
 *
 * @param run - Where its run stands.
 */
export function runLabel(run: TodoRun): string {
  return run.reason ? WHY[run.reason] : PLAIN[run.state];
}
