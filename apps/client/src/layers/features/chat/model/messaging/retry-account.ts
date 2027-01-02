import type { QueryClient } from '@tanstack/react-query';
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import { showRetryAccount, useSessionListStore } from '@/layers/entities/session';
import { useAppStore } from '@/layers/shared/model';

/** The account one send names, and the chat it is for. */
type RetryAccount = NonNullable<ReturnType<typeof useAppStore.getState>['retryAccount']>;

/**
 * The account an error card chose for this chat's next send, if any.
 *
 * A sign-in stays chosen until the server takes a send, so a retry that never
 * arrived asks for it again (DOR-5849). DorkOS credits are good for one try
 * only: a choice left over from a failed send must never start spending later.
 *
 * @param sessionId - The chat being sent to.
 */
export function takeRetryAccount(sessionId: string): RetryAccount | null {
  const { retryAccount, setRetryAccount } = useAppStore.getState();
  if (retryAccount?.sessionId !== sessionId) return null;
  if (retryAccount.id === CREDITS_ACCOUNT_ID) setRetryAccount(null);
  return retryAccount;
}

/**
 * The server took the send: the chat's label moves to the account it named,
 * and the choice is spent, unless a newer one was made meanwhile.
 *
 * @param queryClient - The cache the session list lives in.
 * @param cwd - The list's working directory.
 * @param sent - The account the send named, or `null` when it named none.
 */
export function settleRetryAccount(
  queryClient: QueryClient,
  cwd: string | null,
  sent: RetryAccount | null
): void {
  if (!sent) return;
  // The chat may have been given its real id while the send was on its way.
  const sessionId = useSessionListStore.getState().rekeys[sent.sessionId] ?? sent.sessionId;
  showRetryAccount(queryClient, cwd, { id: sent.id, sessionId });
  const { retryAccount, setRetryAccount } = useAppStore.getState();
  if (retryAccount === sent) setRetryAccount(null);
}
