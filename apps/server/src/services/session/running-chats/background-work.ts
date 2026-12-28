/**
 * Which chats still have background work running (DOR-2065): the computer
 * side's half of the running-chats read. It reads only the projectors on this
 * computer, so `get_session_count` can ask it during a turn; the read a person
 * or an agent sees, filtered by who may see each chat, is
 * `conversations/chat-messages/screen/running-chats.ts` on the space side (spec
 * `computer-side-starts-alone` §5.12).
 *
 * @module services/session/running-chats/background-work
 */
import path from 'node:path';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { AgentChatsCapacity } from '@dorkos/shared/running-chats';
import type { SessionStatus } from '@dorkos/shared/session-stream';
import { agentLaunchMaxLive, agentLaunchSlotsInUse } from '../launch/launch-cap.js';
import { listProjectorStatuses } from '../session-state-projector.js';

/** Queued messages still to start, for the running-chats read (it lists such a chat). */
export { waitingMessagesOf } from '../message-dispatcher/turn-probes.js';

/**
 * "Agent chats at once" as this computer has it now (DOR-5754): the slots
 * taken and the setting's size, for the running-chats read.
 */
export function agentChatsCapacity(): AgentChatsCapacity {
  return {
    used: agentLaunchSlotsInUse(),
    size: agentLaunchMaxLive(),
    setting: 'runtimes.maxAgentChats',
  };
}

/** A live chat as the sources report it. */
export interface LiveProjector {
  sessionId: string;
  cwd?: string | undefined;
  status: SessionStatus;
}

/**
 * Whether background work a session started is still running (DOR-2065): the
 * one server answer the running read and `get_session_count` share.
 *
 * Read from the session's projected running list alone — helpers, shells,
 * Monitors and other tasks the runtime reported, the same list the strip draws.
 * Not from `AgentRuntime.holdsBackgroundWork`, which is also true for a timer
 * the agent set (`/loop`, a scheduled wake) or a report still owed: a chat
 * waiting on a timer has nothing running, so it is not `background`.
 *
 * `true` while anything is counted; otherwise absent, never `false`, because
 * not every runtime reports its background work.
 *
 * @param _sessionId - The session (kept for the sources signature)
 * @param status - Its projected status
 */
export function backgroundWorkOf(_sessionId: string, status: SessionStatus): true | undefined {
  return (status.runningSubagentCount ?? 0) > 0 ? true : undefined;
}

/**
 * The chats on this computer whose agent could still act with nobody writing:
 * background work running ({@link backgroundWorkOf}), and also a timer it set or
 * a report still owed, which only its runtime knows. A move of the agent off
 * this computer waits for them all (W18).
 *
 * @param runtimes - The runtimes registered here
 * @param statuses - Every live projector, replaced in tests
 */
export function chatsHoldingWork(
  runtimes: readonly Pick<AgentRuntime, 'holdsBackgroundWork'>[],
  statuses: () => LiveProjector[] = listProjectorStatuses
): string[] {
  return statuses()
    .filter(
      (entry) =>
        backgroundWorkOf(entry.sessionId, entry.status) === true ||
        runtimes.some((runtime) => runtime.holdsBackgroundWork?.(entry.sessionId) === true)
    )
    .map((entry) => entry.sessionId);
}

/**
 * How many chats working in `folder` still have background work running, by
 * {@link backgroundWorkOf}: the number `get_session_count` reports beside its
 * total (DOR-2065). The same chats that total counts — the ones whose folder
 * is exactly `folder` — so it can never exceed it for a nested agent's work.
 *
 * @param folder - The agent's folder
 * @param statuses - Every live projector, replaced in tests
 */
export function countBackgroundWorkIn(
  folder: string,
  statuses: () => LiveProjector[] = listProjectorStatuses
): number {
  const target = path.resolve(folder);
  return statuses().filter(
    (entry) =>
      entry.cwd !== undefined &&
      path.resolve(entry.cwd) === target &&
      backgroundWorkOf(entry.sessionId, entry.status) === true
  ).length;
}
