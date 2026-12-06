/**
 * The runs that wait for an account (`account_out`) look again as soon as an
 * account is signed in again (DOR-3115), instead of at their next retry, which
 * can be 15 minutes off.
 *
 * @module services/runs/account-wake
 */
import { getRunRecord } from './index.js';

/**
 * Make every waiting `start_turn` due now when any run waits for an account,
 * through the worker's own wake (`wakeAllStarts`, what a run ending uses). Each run
 * asks admission again: one whose account is back goes on it, and the rest
 * wait again. Nothing happens before startup wired the run record, or while
 * no run waits for an account.
 *
 * @returns Whether a run was waiting for an account.
 */
export function wakeAccountWaits(): boolean {
  const record = getRunRecord();
  if (!record || record.store.accountWaits().length === 0) return false;
  record.effects.wakeAllStarts();
  return true;
}
