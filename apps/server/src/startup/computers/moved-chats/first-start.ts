/**
 * What this home saves of a chat when its first turn goes to another computer (spec
 * `space-computer-contract` §6.3; step W20): its runtime, what started it and its agent, in the
 * write that binds it, as a first turn here saves them (`bind-session-write.ts`). The first write
 * wins. No permission level is saved: a remote run's is read when it is signed (`remote-level.ts`).
 *
 * @module startup/computers/moved-chats/first-start
 */
import { eq, isNull, sessionBirthAllocations, sessionMetadata, type Db } from '@dorkos/db';
import type { TaskRun } from '@dorkos/shared/types';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { logger } from '../../../lib/logger.js';
import {
  keepRecordedAgent,
  launchColumns,
} from '../../../services/core/runtime-seam/session-metadata-columns.js';
import { resolveAgentIdForPath } from '../../../services/mesh/agent-path-lookup.js';
import type { FirstStarts } from '../../../services/runs/effects/handlers/start-remote.js';

/** Where a first start finds its agent and its task run. */
export interface FirstStartSources {
  /** The agent list, or `undefined` until it is loaded after a restart. */
  agents(): { getProjectPath(agentId: string): string | undefined } | undefined;
  /** The task run a scheduled start is for, or `undefined` when it cannot be read. */
  taskRunOf(request: TurnStartRequest): Pick<TaskRun, 'cappedAt'> | undefined;
}

/**
 * The first starts of this home's chats on other computers.
 *
 * @param db - The machine store.
 * @param sources - The agent list and the task runs, read at call time.
 */
export function firstStarts(db: Db, sources: FirstStartSources): FirstStarts {
  return {
    agentOfStart(request, agentId) {
      const agents = sources.agents();
      if (!agents) return 'not_loaded';
      const path = agents.getProjectPath(agentId);
      if (!path) {
        logger.warn('[SpaceComputers] a first turn did not start: its agent is gone', {
          runId: request.runId,
          agentId,
        });
        return 'gone';
      }
      // A run whose task file changed keeps no agent on its chat, so its content gets no connected apps.
      const scheduled = request.origin.kind === 'schedule';
      const run = scheduled ? sources.taskRunOf(request) : undefined;
      const onChat = !scheduled || (run !== undefined && !run.cappedAt);
      return { agentId, path, onChat };
    },
    saveFirstStart({ sessionId, runtime, origin, agent }) {
      const chat = eq(sessionMetadata.sessionId, sessionId);
      const saved = db
        .select({ agentPath: sessionMetadata.agentPath })
        .from(sessionMetadata)
        .where(chat)
        .get()?.agentPath;
      // The same agent may be saved under a worktree of its folder.
      if (saved && saved !== agent.path && resolveAgentIdForPath(saved) !== agent.agentId) {
        logger.warn('[SpaceComputers] a first turn did not start: its chat has another agent', {
          sessionId,
          agentId: agent.agentId,
        });
        return false;
      }
      const agentPath = agent.onChat ? agent.path : undefined;
      const savedChat = db
        .insert(sessionMetadata)
        .values({
          sessionId,
          runtime,
          agentPath: agentPath ?? null,
          ...launchColumns(origin),
          createdAt: new Date().toISOString(),
        })
        .onConflictDoUpdate({
          target: sessionMetadata.sessionId,
          set: { runtime, ...keepRecordedAgent(agentPath), ...launchColumns(origin, 'claim') },
          setWhere: isNull(sessionMetadata.runtime),
        })
        .run();
      // A retry with a binding bypasses this writer. A runtime without its binding
      // cannot authorize a new destination. Roll back as for any failed save.
      if (savedChat.changes !== 1) throw new Error('Could not save the first remote chat runtime');
      useReservation(db, sessionId);
      return true;
    },
  };
}

/** The chat has started, so the reservation that kept its id is over. A room's recovery keeps its own. */
function useReservation(db: Db, sessionId: string): void {
  const reserved = eq(sessionBirthAllocations.sessionId, sessionId);
  const row = db.select().from(sessionBirthAllocations).where(reserved).get();
  if (!row || row.internalSource?.kind === 'required-recovery') return;
  const consumed = db.delete(sessionBirthAllocations).where(reserved).run();
  if (consumed.changes !== 1) throw new Error('Could not consume the remote chat reservation');
}
