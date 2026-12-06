import { useAccountUsage, useClaudeAccounts } from '@/layers/shared/model';
import { accountRowState } from '../lib/account-row-state';
import { firstOnSameLogin } from '../lib/same-login';
import { useSigninPolicy } from './use-signin-policy';

/**
 * The name of the account listed before this one that is signed in to the
 * same Claude login, so this row can say so and leave the usage bars to it
 * (DOR-3115). `null` when there is none, or this viewer can't read sign-ins.
 *
 * @param accountId - The account's registry id (`default` for Main).
 */
export function useSameLoginAs(accountId: string | undefined): string | null {
  const { data } = useSigninPolicy();
  const usage = useAccountUsage('claude-code');
  const { nameFor } = useClaudeAccounts();
  if (!accountId || !data) return null;
  const rows = data.accounts.map((account) => ({
    accountId: account.accountId,
    path: account.path,
    login: account.login,
    // The row's own test: every row but a signed-out one draws bars.
    showsBars:
      accountRowState({
        identity: account.identity,
        signInState: (usage.byId.get(account.accountId) ?? usage.byPath.get(account.path))
          ?.signInState,
      }).kind !== 'signed-out',
  }));
  const first = firstOnSameLogin(rows, accountId);
  return first ? nameFor(first.path) : null;
}
