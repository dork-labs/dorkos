/**
 * The chat's account a person's out-chat limit names (DOR-5190): its folder and
 * the window that rejected work, read from the usage ledger here, at the
 * composition root, so the computer side reads no front-door code.
 *
 * @module startup/accounts/out-account
 */
import { getAccountUsageStore } from '../../services/core/usage/current-usage-store.js';
import type { OutAccount } from '../../services/session/turn-port/chat-account-out.js';

/** The runtime whose accounts a session limit names. */
const RUNTIME = 'claude-code';

/**
 * An account's folder and rejected window, by its registry id.
 *
 * @param accountId - The account.
 * @returns What the ledger knows, or `undefined` for an account it does not list.
 */
export function outAccountOf(accountId: string): OutAccount | undefined {
  const store = getAccountUsageStore();
  const account = store?.listAccounts(RUNTIME).find((entry) => entry.id === accountId);
  if (!store || !account) return undefined;
  return { path: account.path, limit: store.usageOfAccount(account).limit };
}
