/**
 * Teach the approval card to name what it is about to act on (DOR-1929). The
 * registries are the ones the tools' own handlers already use, so a card names
 * a thing exactly when the call that follows would find it.
 *
 * Wired beside the tier gate rather than inside it: this is legibility, not
 * enforcement, and the two fail in opposite directions on purpose. An unwired
 * tier gate REFUSES; unwired resolvers just leave the raw ids on the card, the
 * way they read before this existed. Nothing here may ever be able to block a
 * call — a card that cannot look up a name must still be a card.
 *
 * @module startup/steps/capability-wiring/approval-subject-names
 */
import { initApprovalSubjectResolvers } from '../../../services/core/approvals/index.js';
import { createReportsToChain } from '../../../services/heartbeats/reports-to.js';
import { initManagerNames } from '../../../services/mesh/doors/agent-update-capability.js';
import { agentRequestSubjectName } from '../../../services/connectors/access/approval-requests.js';
import type { ServerRefs } from '../../server-refs.js';
import type { OpenConfigAndDatabaseResult } from '../config-and-database.js';
import type { WireRoomsResult } from '../rooms.js';

/**
 * Wire the approval card's name lookups for agents, tasks, rooms and agent requests, and for
 * who an agent would report to.
 *
 * @param refs - The server's live references; the agent and task registries are read per call.
 * @param roomStore - The room store, for a room's display name.
 * @param db - The database, for an agent request's subject.
 */
export function wireApprovalSubjectNames(
  refs: ServerRefs,
  roomStore: WireRoomsResult['roomStore'],
  db: OpenConfigAndDatabaseResult['db']
): void {
  // Both names come from the agent's own `agent.json`. The card also shows the id.
  const agentName = (id: string) => {
    const agent = refs.meshCore?.get(id);
    // An empty display name is allowed, and is no name.
    return agent?.displayName || agent?.name;
  };
  const chain = createReportsToChain({ get: (id) => refs.meshCore?.get(id) });
  initManagerNames((id) => {
    // What the id is decides, never whether it has a name: an agent never reads as the owner.
    if (refs.meshCore?.get(id)) return { agent: agentName(id) ?? '' };
    // The owner is the one person an agent can report to today.
    return chain.names(id) ? 'owner' : undefined;
  });
  initApprovalSubjectResolvers({
    agent: agentName,
    task: (id) => {
      const task = refs.taskStore?.getTask(id);
      return task ? (task.displayName ?? task.name) : undefined;
    },
    // What a person calls the room: `#slug` for a channel, the title otherwise,
    // the same rule the client's `roomDisplayTitle` follows.
    room: (id) => {
      const room = roomStore.getRoom(id);
      if (!room) return undefined;
      return room.kind === 'channel' && room.slug ? `#${room.slug}` : room.title;
    },
    // The agent that asked and the app, for one agent approving another's request.
    agent_request: agentRequestSubjectName(db, agentName),
  });
}
