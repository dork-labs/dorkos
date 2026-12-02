import { useQuery } from '@tanstack/react-query';
import { useTransport } from '@/layers/shared/model';

/** The query key of the agents waiting on each account. */
export const ACCOUNT_WAITS_KEY = ['account-waits'] as const;

/** How often a mounted reader asks again: runs start waiting and stop on their own. */
const ACCOUNT_WAITS_REFRESH_MS = 30_000;

const NO_AGENTS: readonly string[] = [];

/**
 * The agents whose runs wait on one account because no account had room
 * (`account_out`, DOR-3115), by Mesh id, the longest waiting first. Read only
 * while `enabled`, which a caller sets while the account is signed out; a
 * viewer the server refuses reads none.
 *
 * @param accountId - The account's id (`default` for Main), or nothing to read nothing.
 * @param enabled - Whether to read at all.
 */
export function useAgentsWaitingOn(
  accountId: string | null | undefined,
  enabled = true
): readonly string[] {
  const transport = useTransport();
  const { data } = useQuery({
    queryKey: ACCOUNT_WAITS_KEY,
    queryFn: () => transport.getAccountWaits(),
    enabled: enabled && !!accountId,
    refetchInterval: ACCOUNT_WAITS_REFRESH_MS,
    retry: false,
  });
  if (!accountId) return NO_AGENTS;
  return data?.accounts.find((account) => account.accountId === accountId)?.agentIds ?? NO_AGENTS;
}
