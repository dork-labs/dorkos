/**
 * Boot for to-dos and the one runner of their turns (ADR `261214-165920`): the to-dos domain with
 * the run record's answers it needs, and the work queue's settings and doors, whose changes start
 * a pass. Kept apart so `session-services.ts` holds one call.
 *
 * @module startup/steps/todos/todo-turn-boot
 */
import type { Db } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import { validateBoundaryOrDorkHome } from '../../../lib/boundary.js';
import { isInsideRoomsDir } from '../../../services/core/agent-identity/index.js';
import {
  chatHoldsOutsideText,
  sendingChatHolds,
} from '../../../services/core/turn-power/chat-outside-words.js';
import { passedOnLevelOf } from '../../../services/core/turn-power/turn-levels.js';
import { primaryOf } from '../../../services/session/resolution/session-key-registry.js';
import { agentPause } from '../../../services/mesh/pause/agent-pause.js';
import { launchPlaceRefusal } from '../../../services/session/launch/launch-caller.js';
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

import { createDirectChatPlace } from '../../computers/moved-chats/direct-chat-places.js';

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
    directChatPlace: createDirectChatPlace(deps.db),
    // Before the run record is up nothing can say a turn ended, so it counts as live.
    turnLive: (turnId) => {
      const record = getRunRecord();
      return record ? wakeTurnLive(record, 'todo', turnId) : true;
    },
    limits: new WorkQueueStore(deps.db),
    folderRefusal: (agentPath, folder) => folderRefusal(deps.meshCore(), agentPath, folder),
    onRunEnded: (listener) =>
      turnPort()?.watch((run) => {
        if (RUN_ENDS.has(run.status)) listener();
      }),
    onAgentResumed: (listener) => agentPause()?.onResumed(() => listener()),
    chatHolds: runChatHolds,
  });
  const workQueue = wireWorkQueue({
    db: deps.db,
    meshCore: deps.meshCore,
    holdOf: (agentId) => todos.todoTurns.holdOf(agentId),
    wake: () => todos.pump(),
  });
  return { todos, workQueue };
}

/**
 * Whether a message sent from a to-do run's chat would carry a hold on, so the run-end ask goes to
 * the person rather than an agent that would read it in a marked turn (DOR-5703). The chat send's
 * own rule (`sendingChatHolds`, with its level read as `senderCeilingJson` reads it), or the chat
 * holding outside text at all: either way, the person is asked.
 *
 * @param sessionId - The run's chat.
 */
function runChatHolds(sessionId: string): boolean {
  const levelKnown =
    passedOnLevelOf(sessionId) !== undefined || passedOnLevelOf(primaryOf(sessionId)) !== undefined;
  return sendingChatHolds(sessionId, levelKnown) || chatHoldsOutsideText(sessionId);
}

/**
 * Why an agent may not work in a to-do's folder: the three checks its own start makes
 * (`session-start-preflight.ts`), asked as the agent, so a to-do's folder is never looser than the
 * agent's own start (DOR-5704). Asked when the to-do is made and again at each start.
 *
 * @param meshCore - Mesh, which lists the registered homes.
 * @param agentPath - The agent's home.
 * @param folder - The to-do's folder.
 */
async function folderRefusal(
  meshCore: MeshCore | undefined,
  agentPath: string,
  folder: string
): Promise<{ refused: string } | { cwd: string }> {
  let cwd: string;
  try {
    cwd = await validateBoundaryOrDorkHome(folder);
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }
  if (isInsideRoomsDir(cwd)) return { refused: "it is inside a room's files." };
  const place = launchPlaceRefusal(meshCore, { kind: 'agent', agentPath }, { cwd });
  return place ? { refused: place.message } : { cwd };
}
