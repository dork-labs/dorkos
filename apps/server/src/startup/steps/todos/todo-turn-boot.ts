/**
 * Boot for to-dos and the one runner of their turns (ADR `261214-165920`): the to-dos domain with
 * the run record's answers it needs, and the work queue's settings and doors, whose changes start
 * a pass. Kept apart so `session-services.ts` holds one call.
 *
 * @module startup/steps/todos/todo-turn-boot
 */
import type { Db } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import { agentPause } from '../../../services/mesh/pause/agent-pause.js';
import { getRunRecord, turnPort, wakeChat } from '../../../services/runs/index.js';
import { RUN_ENDS } from '../../../services/runs/run-turn-stream.js';
import { wakeTurnLive } from '../../../services/runs/effects/wake-turn-live.js';
import {
  wireTodos,
  type TodoWiring,
  type TodoWiringDeps,
} from '../../../services/todos/todo-wiring.js';
import {
  wireWorkQueue,
  type WorkQueueWiring,
} from '../../../services/work-queue/work-queue-wiring.js';
import { WorkQueueStore } from '../../../services/work-queue/work-queue-store.js';

/** What boot hands this step. */
export interface TodoTurnBootDeps extends Pick<TodoWiringDeps, 'reserveChat'> {
  /** The DorkOS database. */
  db: Db;
  /** The agent registry, read lazily: Mesh starts later in boot, or not at all. */
  meshCore: () => MeshCore | undefined;
}

/**
 * Wire to-dos, their turn runner and the work queue's settings.
 *
 * @param deps - The database, the lazy agent registry and the local chat reservation.
 */
export function wireTodoTurns(deps: TodoTurnBootDeps): {
  todos: TodoWiring;
  workQueue: WorkQueueWiring;
} {
  const todos = wireTodos({
    db: deps.db,
    meshCore: deps.meshCore,
    wake: wakeChat,
    reserveChat: deps.reserveChat,
    // Before the run record is up nothing can say a turn ended, so it counts as live.
    turnLive: (turnId) => {
      const record = getRunRecord();
      return record ? wakeTurnLive(record, 'todo', turnId) : true;
    },
    limits: new WorkQueueStore(deps.db),
    onRunEnded: (listener) =>
      turnPort()?.watch((run) => {
        if (RUN_ENDS.has(run.status)) listener();
      }),
    onAgentResumed: (listener) => agentPause()?.onResumed(() => listener()),
  });
  const workQueue = wireWorkQueue({
    db: deps.db,
    meshCore: deps.meshCore,
    holdOf: (agentId) => todos.todoTurns.holdOf(agentId),
    wake: () => todos.pump(),
  });
  return { todos, workQueue };
}
