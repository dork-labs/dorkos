/**
 * To-dos — what this agent has to do, to whom and by when (spec `heartbeats` §12), as one ranked
 * list (ADR 261214-165920, DOR-5705). Its open to-dos read in the order they start. Anyone may read
 * any agent's list, so this page is pushed from every agent's profile. On someone else's agent it
 * is facts only, with no controls, like every other row there. Every open to-do says why it is or
 * isn't starting. On your own agents and DorkBot the queue's switches sit on top, and you can drag
 * to-dos into order, mark one kept, drop it, or add one.
 *
 * @module features/profile/ui/pages/TodoPromisesPage
 */
import { useMemo } from 'react';
import { useWorkQueue } from '@/layers/entities/work-queue';
import { TodoPromiseList, rosterNameLookup } from '@/layers/features/todos';
import { deriveRelationship } from '../../lib/profile-relationship';
import { QueueSwitches } from './QueueSwitches';
import type { ProfilePageContentProps } from './types';

/** This agent's to-dos: one ranked list, with its queue's switches on your own agents. */
export function TodoPromisesPage({ member, roster }: ProfilePageContentProps) {
  const agentId = member.agent?.manifestId;
  const nameOf = useMemo(() => rosterNameLookup(roster), [roster]);
  const relationship = deriveRelationship(member, roster);
  const yours = relationship === 'managed' || relationship === 'system';
  if (!agentId) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto" data-slot="profile-todos">
      {yours ? (
        <YourAgentTodos agentId={agentId} nameOf={nameOf} />
      ) : (
        <TodoPromiseList agentId={agentId} nameOf={nameOf} ranked readOnly />
      )}
    </div>
  );
}

/** Your own agent's list: the switches, then the list. */
function YourAgentTodos({
  agentId,
  nameOf,
}: {
  agentId: string;
  nameOf: (id: string) => string | undefined;
}) {
  const queue = useWorkQueue(agentId);
  return (
    <>
      {queue.data && <QueueSwitches agentId={agentId} queue={queue.data} />}
      <TodoPromiseList agentId={agentId} nameOf={nameOf} canAdd ranked />
    </>
  );
}
