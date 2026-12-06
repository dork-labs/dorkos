import { useQuery } from '@tanstack/react-query';
import type { AccountWaits } from '@dorkos/shared/run-schemas';
import { useTransport } from '@/layers/shared/model';

/** The query key of the agents waiting on each account. */
export const ACCOUNT_WAITS_KEY = ['account-waits'] as const;

/** How often a mounted reader asks again: runs start waiting and stop on their own. */
const ACCOUNT_WAITS_REFRESH_MS = 30_000;

const NO_AGENTS: readonly string[] = [];

/**
 * Every account with agents waiting on it (`account_out`, DOR-3115), read only
 * while `enabled`. A viewer the server refuses reads none.
 *
 * @param enabled - Whether to read at all; a caller sets it while an account is signed out.
 */
export function useAccountWaits(enabled: boolean): AccountWaits | undefined {
  const transport = useTransport();
  const { data } = useQuery({
    queryKey: ACCOUNT_WAITS_KEY,
    queryFn: () => transport.getAccountWaits(),
    enabled,
    refetchInterval: ACCOUNT_WAITS_REFRESH_MS,
    retry: false,
  });
  return data;
}

/**
 * The agents whose runs wait on one account because no account had room
 * (`account_out`, DOR-3115), by Mesh id, the longest waiting first. Read only
 * while `enabled`, which a caller sets while the account is signed out.
 *
 * @param accountId - The account's id (`default` for Main), or nothing to read nothing.
 * @param enabled - Whether to read at all.
 */
export function useAgentsWaitingOn(
  accountId: string | null | undefined,
  enabled = true
): readonly string[] {
  const data = useAccountWaits(enabled && !!accountId);
  if (!accountId) return NO_AGENTS;
  return data?.accounts.find((account) => account.accountId === accountId)?.agentIds ?? NO_AGENTS;
}
