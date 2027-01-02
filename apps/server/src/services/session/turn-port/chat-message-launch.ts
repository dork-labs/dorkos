/** Chat messages and personal to-do wakes keep distinct senders and birth receipts. */
import { chatClientId } from '@dorkos/shared/chat-client-id';
import { parseDorkReference } from '@dorkos/shared/dork-ref';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import type { RoomSessionPlacePort } from '../../workspace/room-session-place.js';
import type { DispatchSessionMessageOpts } from '../launch/launch-session.js';
import type { TodoLaunchSource } from '../launch/resolve-chat-place.js';
import { turnPortClientId } from './client-id.js';

type MessageLaunch = Pick<
  DispatchSessionMessageOpts,
  'clientId' | 'freshDmBirth' | 'chatBirthSource'
>;

/** Private local reader. A run's wire fields alone never identify a fresh chat. */
export type TodoLaunchReader = (
  request: TurnStartRequest,
  agentPath: string
) => TodoLaunchSource | undefined;

/**
 * Resolve a message's lock and first-bind receipt together. Only the actual
 * sending chat can open a fresh DM on its first attempt (T6b).
 *
 * @param request - The start.
 * @param agentPath - The agent's home on this computer.
 * @param place - The room seats, on a computer that keeps them.
 * @param todoLaunch - Matches a to-do's start to its saved row, on the computer that keeps to-dos.
 * @param homeSavesTodos - This is an agent computer: its home keeps the to-dos (step W20).
 */
export function chatMessageLaunchOf(
  request: TurnStartRequest,
  agentPath: string | undefined,
  place: RoomSessionPlacePort | undefined,
  todoLaunch?: TodoLaunchReader,
  homeSavesTodos = false
): MessageLaunch | undefined {
  const chat = request.newDirectChat;
  if (chat && (request.origin.kind !== 'chat-message' || request.attempt !== 1)) {
    throw new Error('Only a chat message’s first attempt opens a direct chat');
  }
  if (request.origin.kind !== 'chat-message') return;
  if (homeSavesTodos && isTodoFromHome(request))
    return { clientId: turnPortClientId(request.runId) };
  if (
    !chat &&
    request.askedByRef === undefined &&
    agentPath &&
    !place?.directSeat?.(request.sessionId)
  ) {
    const todo = todoLaunch?.(request, agentPath);
    if (todo) return { clientId: turnPortClientId(request.runId), chatBirthSource: todo };
  }
  const sender = parseDorkReference(request.askedByRef);
  if (sender.ok && sender.value.kind === 'todo')
    return directTodoLaunchOf(request, agentPath, place);
  if (!sender.ok || sender.value.kind !== 'chat') {
    throw new Error('A chat message names the chat that sent it');
  }
  const clientId = chatClientId(sender.value.id);
  if (!chat) return { clientId };
  if (sender.value.id !== chat.fromSessionId) {
    throw new Error('A direct chat is opened only by the chat that sent its message');
  }
  return {
    clientId,
    freshDmBirth: {
      kind: 'chat-message',
      delivery: 'live-fresh',
      allocationCreatedAt: chat.allocationCreatedAt,
      receiptId: chat.receiptId,
      queueMessageId: request.runId,
      fromSessionId: chat.fromSessionId,
      fromAgentPath: chat.fromAgentPath,
      targetAgent: chat.targetAgent,
    },
  };
}

/**
 * Whether an agent computer's start is a to-do's: no chat sent it. The to-do,
 * its Direct chat and its new chat's reservation are the home's, which matched
 * them before it sent the start. What the start itself shows is checked here:
 * nobody attends it, it names the level it is held to, and it opens no chat.
 */
function isTodoFromHome(request: TurnStartRequest): boolean {
  const asked = request.askedByRef === undefined ? null : parseDorkReference(request.askedByRef);
  return (
    (asked === null || (asked.ok && asked.value.kind === 'todo' && !request.carriedMarks)) &&
    request.agentId !== undefined &&
    request.unattended === true &&
    request.permissionCeiling !== undefined &&
    request.tier === 'owner' &&
    !request.newDirectChat
  );
}

/** Use the run's own identity for a to-do wake. There is no sending chat. */
function directTodoLaunchOf(
  request: TurnStartRequest,
  agentPath: string | undefined,
  place: RoomSessionPlacePort | undefined
): MessageLaunch {
  const seat = place?.directSeat?.(request.sessionId);
  if (
    !seat ||
    seat.agentPath !== agentPath ||
    request.newDirectChat ||
    !request.unattended ||
    request.permissionCeiling === undefined ||
    request.carriedMarks ||
    request.tier !== 'owner'
  )
    throw new Error('This to-do needs its agent’s Direct chat and saved level.');
  const clientId = turnPortClientId(request.runId);
  const birth = place?.pendingSeatBirth?.(request.sessionId);
  if (!birth) return { clientId };
  if (
    request.attempt !== 1 ||
    birth.roomId !== seat.roomId ||
    birth.authorId !== seat.authorId ||
    birth.agentPath !== seat.agentPath
  )
    throw new Error('This to-do’s Direct chat changed before it could start.');
  return { clientId, chatBirthSource: { roomSeat: { ...birth, directTodo: true } } };
}
