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
import { chatBirthSources } from '@dorkos/shared/turn-start-hooks';
import { logger } from '../../../lib/logger.js';
import {
  isPersonChatWriteRefusal,
  readDraftSource,
  type PersonChatBinding,
} from '../../../services/core/runtime-seam/person-draft-settings.js';
import {
  assertBindingSource,
  bindForwardedPersonChat,
} from '../../../services/core/runtime-seam/bind-session-write.js';
import {
  withSessionBirthWrite,
  type RoomSeatBirthWriteContext,
} from '../../../services/core/runtime-seam/session-birth-write.js';
import {
  keepRecordedAgent,
  launchColumns,
} from '../../../services/core/runtime-seam/session-metadata-columns.js';
import { resolveAgentIdForPath } from '../../../services/mesh/agent-path-lookup.js';
import type { FirstStarts } from '../../../services/runs/effects/handlers/start-remote.js';
import { roomSeatOf } from '../../../services/session/launch/resolve-chat-place.js';
import { chatBoxLaunchOf } from '../../../services/session/turn-port/chat-box-launch.js';
import { chatMessageLaunchOf } from '../../../services/session/turn-port/chat-message-launch.js';
import type { RoomSessionPlacePort } from '../../../services/workspace/room-session-place.js';

/** Where a first start finds its agent and its task run. */
export interface FirstStartSources {
  /** The agent list, or `undefined` until it is loaded after a restart. */
  agents(): { getProjectPath(agentId: string): string | undefined } | undefined;
  /** The home's room ledger, read inside the binding transaction. */
  roomPlace?(): RoomSessionPlacePort | undefined;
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
    saveFirstStart({ request, runtime, agent }) {
      const { sessionId, origin } = request;
      const chat = eq(sessionMetadata.sessionId, sessionId);
      const existing = db
        .select({ agentPath: sessionMetadata.agentPath })
        .from(sessionMetadata)
        .where(chat)
        .get();
      const saved = existing?.agentPath;
      // The same agent may be saved under a worktree of its folder.
      if (saved && saved !== agent.path && resolveAgentIdForPath(saved) !== agent.agentId) {
        logger.warn('[SpaceComputers] a first turn did not start: its chat has another agent', {
          sessionId,
          agentId: agent.agentId,
        });
        return false;
      }
      const agentPath = agent.onChat ? agent.path : undefined;
      // Replacing a seat retires the old reservation. Its absence cannot tell
      // a waiting turn on the old seat from an ordinary pre-allocation chat.
      const room = request.room;
      if (room?.bound) {
        const ledger = chatBirthSources<Db>();
        const current = ledger.roomSeat(db, room.roomId, room.authorId);
        const author = ledger.author(db, room.authorId);
        if (
          current?.sessionId !== sessionId ||
          author?.kind !== 'agent' ||
          author.retiredAt !== null ||
          author.naturalKey !== agentPath ||
          room.agentPath !== agentPath
        )
          throw new Error('Room seat changed before the first remote start');
      }
      const write = (tx: Pick<Db, 'insert'>, fields: { modelLaunchState?: 'pending-v1' }) => {
        const savedChat = tx
          .insert(sessionMetadata)
          .values({
            sessionId,
            runtime,
            agentPath: agentPath ?? null,
            ...launchColumns(origin),
            ...fields,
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
        if (savedChat.changes !== 1)
          throw new Error('Could not save the first remote chat runtime');
      };
      const reserved = eq(sessionBirthAllocations.sessionId, sessionId);
      const row = db.select().from(sessionBirthAllocations).where(reserved).get();
      const person = request.chatBox?.personSource;
      const claimed = roomSeatOf(person);
      if (
        (person && !claimed) ||
        row?.sourceKind === 'person-agent' ||
        row?.sourceKind === 'person-location' ||
        (existing && readDraftSource(db, sessionId))
      ) {
        // A missing claim must not turn a reserved chat into a legacy start.
        if (!agentPath || sources.agents()?.getProjectPath(agent.agentId) !== agentPath)
          return false;
        const source = firstPersonSource(request, agent.agentId);
        if (!source) return false;
        try {
          return bindForwardedPersonChat(db, sessionId, runtime, agentPath, source);
        } catch (error) {
          if (isPersonChatWriteRefusal(error)) return false;
          throw error;
        }
      }
      if (row?.internalSource?.kind === 'room-seat' || claimed) {
        // The admitted request, the live seat and its reservation must still agree.
        // Only a fresh insert gets a marker. A settings-first claim keeps its own.
        const seat = firstSeat(request, agent.path, sources.roomPlace?.());
        if (!seat || sources.agents()?.getProjectPath(agent.agentId) !== agent.path)
          throw new Error('Room seat changed before the first remote start');
        assertBindingSource(runtime, origin, agentPath, seat);
        withSessionBirthWrite(db, sessionId, seat, write);
      } else {
        write(db, {});
        // A room's required recovery uses its own reservation.
        if (row && row.internalSource?.kind !== 'required-recovery') {
          const consumed = db.delete(sessionBirthAllocations).where(reserved).run();
          if (consumed.changes !== 1)
            throw new Error('Could not consume the remote chat reservation');
        }
      }
      return true;
    },
  };
}

/** Match the home’s admitted source before the start takes the destination’s working folder. */
function firstPersonSource(
  request: TurnStartRequest,
  agentId: string
): PersonChatBinding | undefined {
  if (
    request.room ||
    request.agentId !== agentId ||
    request.origin.kind !== 'interactive' ||
    request.launcher?.kind !== 'person'
  )
    return;
  const source = chatBoxLaunchOf(request)?.launch.chatBirthSource;
  if (!source) return;
  if ('birth' in source) {
    const { birth } = source;
    if (birth.kind === 'person-agent')
      return birth.registeredAgentId === agentId ? source : undefined;
    if (birth.cwd === request.cwd && birth.sourceCreatedAt !== undefined) return source;
  } else if ('draft' in source) {
    const { draft } = source;
    if (draft.sourceKind === 'person-agent')
      return draft.registeredAgentId === agentId ? source : undefined;
    if (draft.sourcePath === request.cwd) return source;
  }
}

/** Use the same source as local dispatch. A chat id alone cannot identify a fresh room turn. */
function firstSeat(
  request: TurnStartRequest,
  path: string,
  place: RoomSessionPlacePort | undefined
): RoomSeatBirthWriteContext | undefined {
  const birth = place?.pendingSeatBirth?.(request.sessionId);
  if (!birth || birth.agentPath !== path) return;
  if (request.room) {
    const { bound, roomId, authorId } = request.room;
    if (bound && roomId === birth.roomId && authorId === birth.authorId) {
      const { delivery: _person, directTodo: _todo, ...seat } = birth;
      return seat;
    }
    return;
  }
  if (request.chatBox) {
    const person = roomSeatOf(chatBoxLaunchOf(request)?.launch.chatBirthSource);
    if (
      person?.delivery === 'person-http' &&
      person.roomId === birth.roomId &&
      person.authorId === birth.authorId &&
      person.agentPath === path
    )
      return person;
    return;
  }
  const todo = roomSeatOf(chatMessageLaunchOf(request, path, place)?.chatBirthSource);
  if (todo?.directTodo) return todo;
}
