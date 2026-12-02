import { useMemo } from 'react';
import { useRegisteredAgents } from '@/layers/entities/mesh';
import { useAgentsWaitingOn } from '@/layers/entities/runtime';

/** One agent waiting on an account, by id and the name a person knows it by. */
export interface WaitingAgent {
  id: string;
  name: string;
}

/**
 * The agents waiting on one account (DOR-3115), named, the longest waiting
 * first. An agent the registry no longer lists is left out.
 *
 * @param accountId - The account's id (`default` for Main), or nothing to read nothing.
 * @param enabled - Whether to read at all; a caller sets it while the account is signed out.
 */
export function useAgentsWaitingOnAccount(
  accountId: string | null | undefined,
  enabled = true
): WaitingAgent[] {
  const ids = useAgentsWaitingOn(accountId, enabled);
  const { data } = useRegisteredAgents(undefined, enabled && ids.length > 0);
  return useMemo(() => {
    const byId = new Map((data?.agents ?? []).map((agent) => [agent.id, agent]));
    return ids.flatMap((id) => {
      const agent = byId.get(id);
      return agent ? [{ id, name: agent.displayName ?? agent.name }] : [];
    });
  }, [ids, data]);
}
