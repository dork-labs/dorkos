/**
 * The to-do runner's seams for unit tests: reads to-dos from the test database, every agent's
 * queue on with `target` slots, the install stop lifted, and every run ended at once unless the
 * test says which are still live.
 */
import type { Db } from '@dorkos/db';
import type { TodoTurnLaunch, TodoTurnsDeps } from '../todo-turns.js';
import { TodoStore } from '../todo-store.js';

/** What a test may change about the runner's world. */
export interface RunnerWorld {
  /** Agents whose queue is off. */
  off: Set<string>;
  /** Whether the install stop is set. */
  stopped: boolean;
  /** How many to-do turns each agent may run at once. */
  target: number;
  /** Ledger row ids whose run is still live. */
  live: Set<string>;
}

/**
 * A fresh runner world and the seams that read it.
 *
 * @param db - The test database.
 */
export function runnerSeams(
  db: Db
): { world: RunnerWorld } & Pick<TodoTurnsDeps, 'readTodo' | 'turnLive' | 'limits'> {
  const world: RunnerWorld = { off: new Set(), stopped: false, target: 1, live: new Set() };
  const store = new TodoStore(db);
  return {
    world,
    readTodo: (id) => store.get(id),
    turnLive: (turnId) => world.live.has(turnId),
    limits: {
      allStopped: () => world.stopped,
      settings: (agentId) => ({ enabled: !world.off.has(agentId), target: world.target }),
    },
  };
}

/**
 * A launcher that records each launch in `launches`, runs it in chat `chat-<n>`, and keeps its run
 * live in `world` until the test ends it; no agent paused, the rooms' budget never spent.
 *
 * @param world - The runner world whose `live` set the launched runs join.
 * @param launches - Where each launch is recorded.
 */
export function launchSeams(
  world: RunnerWorld,
  launches: TodoTurnLaunch[]
): Pick<TodoTurnsDeps, 'prepare' | 'wake' | 'isPaused' | 'sharedBudget' | 'readSource'> {
  return {
    prepare: async (request) => {
      launches.push(request);
      return { sessionId: `chat-${launches.length}`, content: request.content, tier: 'owner' };
    },
    wake: (request) => world.live.add(request.eventId).size > 0,
    isPaused: () => false,
    sharedBudget: () => true,
    readSource: () => undefined,
  };
}
