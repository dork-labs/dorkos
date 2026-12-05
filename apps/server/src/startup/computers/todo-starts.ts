import { isDeepStrictEqual } from 'node:util';
import {
  agents,
  eq,
  sessionBirthAllocations,
  sessionMetadata,
  type Db,
  type DbTransaction,
  type TodoTurnRow,
} from '@dorkos/db';
import { isPersonalComputer } from '../../services/core/server-role/role-checks.js';
import {
  assertFreshSessionBirthKey,
  SessionBirthWriteError,
} from '../../services/core/runtime-seam/session-birth-write.js';
import { currentTodoWake } from '../../services/runs/effects/todo-wake.js';
import { getRunRecord } from '../../services/runs/index.js';
import type { TodoLaunchReader } from '../../services/session/turn-port/chat-message-launch.js';

function reserveChat(tx: DbTransaction, turn: TodoTurnRow) {
  const sessionId = turn.sessionId;
  if (!sessionId || !turn.startedAt) throw new SessionBirthWriteError('source');
  assertFreshSessionBirthKey(tx, sessionId);
  if (tx.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get())
    throw new SessionBirthWriteError('metadata');
  tx.insert(sessionBirthAllocations)
    .values({
      version: 1,
      sessionId,
      createdAt: turn.startedAt,
      sourceKind: 'internal',
      internalSource: { kind: 'server-mint', owner: 'todo-turn', mintedSessionId: sessionId },
    })
    .run();
}

/** Connect the local to-do ledger and computer allocation only on the computer that owns both. */
export function localTodoStarts(db: Db) {
  if (!isPersonalComputer()) return;
  const todoLaunch: TodoLaunchReader = (request, agentPath) => {
    const { sessionId, runtime, agentId } = request;
    if (
      !runtime ||
      !agentId ||
      !request.unattended ||
      !request.permissionCeiling ||
      request.tier !== 'owner'
    )
      return;
    const record = getRunRecord();
    const original = currentTodoWake(db, record, request);
    if (!original) return;
    const sourceIsCurrent = (tx: Pick<Db, 'select'>) => {
      const agent = tx.select().from(agents).where(eq(agents.id, agentId)).get();
      return (
        agent?.projectPath === agentPath &&
        agent.runtime === runtime &&
        record === getRunRecord() &&
        isDeepStrictEqual(currentTodoWake(tx, record, request), original)
      );
    };
    const allocation = () =>
      db
        .select()
        .from(sessionBirthAllocations)
        .where(eq(sessionBirthAllocations.sessionId, sessionId))
        .get();
    if (request.attempt > 1) {
      const currentBinding = () => {
        const chat = db
          .select()
          .from(sessionMetadata)
          .where(eq(sessionMetadata.sessionId, sessionId))
          .get();
        if (
          chat?.modelLaunchState &&
          chat.runtime === runtime &&
          chat.agentPath === agentPath &&
          chat.launchOrigin === 'chat-message' &&
          !allocation()
        )
          return chat.createdAt;
      };
      const boundAt = currentBinding();
      if (!boundAt) return;
      return {
        assertRetainedTodo(id, owner, path) {
          if (
            id !== sessionId ||
            owner !== runtime ||
            path !== agentPath ||
            currentBinding() !== boundAt ||
            !sourceIsCurrent(db)
          )
            throw new SessionBirthWriteError('source');
        },
      };
    }
    const reserved = allocation();
    if (
      reserved?.version !== 1 ||
      reserved.createdAt !== original.turn.createdAt ||
      reserved.sourceKind !== 'internal' ||
      reserved.internalSource?.kind !== 'server-mint' ||
      reserved.internalSource.owner !== 'todo-turn' ||
      reserved.internalSource.mintedSessionId !== sessionId
    )
      return;
    return {
      todo: {
        kind: 'todo-turn',
        sessionId,
        runtime,
        agentPath,
        allocationCreatedAt: original.turn.createdAt,
        sourceIsCurrent,
      },
    };
  };
  return { reserveChat, todoLaunch };
}
