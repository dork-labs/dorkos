import type { AccountUsage } from '@dorkos/shared/account-usage';
import { accountRowState, type AccountRowState } from '../lib/account-row-state';
import { useSigninPolicy } from './use-signin-policy';

/**
 * An account row's sign-in state, picked by {@link accountRowState} from the
 * owner-only identity review and the usage probe's reading.
 *
 * @param accountId - The account's registry id; without one there is no identity to review.
 * @param signInState - The usage probe's signed-in reading.
 */
export function useAccountRowState(
  accountId: string | undefined,
  signInState: AccountUsage['signInState']
): AccountRowState {
  const { data } = useSigninPolicy();
  const identity = accountId
    ? data?.accounts.find((account) => account.accountId === accountId)?.identity
    : undefined;
  return accountRowState({ identity, signInState });
}
