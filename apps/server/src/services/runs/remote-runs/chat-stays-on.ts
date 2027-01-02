/**
 * Whether a chat stays behind on a computer its agent has left, so it takes no
 * new turn (spec `space-computer-contract` §9; step W18). It asks the one
 * target rule (`remote-target.ts`), so the app shows it exactly when a new
 * message would wait `bound_elsewhere`.
 *
 * @module services/runs/remote-runs/chat-stays-on
 */
import type { SessionStaysOn } from '@dorkos/shared/schemas';
import { remoteTargetOf, type RemoteTargetSources } from './remote-target.js';

/**
 * The computer a chat stays on, or `undefined` when it can take a turn.
 *
 * @param sources - The bindings, the placements and the computers.
 * @param nameOf - The home's own name for a computer, by its reference.
 * @param sessionId - The chat.
 * @param agentId - The agent the message is for, when known; else the chat's own.
 */
export function chatStaysOn(
  sources: RemoteTargetSources,
  nameOf: (hostRef: string) => string | undefined,
  sessionId: string,
  agentId?: string
): SessionStaysOn | undefined {
  const target = remoteTargetOf(sources, sessionId, agentId);
  if (target.kind !== 'wait' || target.wait !== 'bound_elsewhere') return undefined;
  const hostId = sources.bindingOf(sessionId)?.hostId;
  const computerName = hostId === undefined ? undefined : nameOf(hostId);
  return computerName === undefined ? {} : { computerName };
}
