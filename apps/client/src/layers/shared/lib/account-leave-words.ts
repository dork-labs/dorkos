/**
 * How the app says why work left an account, after the account's name: "Work
 * ran out of usage". One map, so a task run's line and a chat's "Continued"
 * lines never word the same reason two ways.
 *
 * @module shared/lib/account-leave-words
 */
import type { AccountLeaveReason } from '@dorkos/shared/turn-account';

/** The words for each reason an account was left. */
export const ACCOUNT_LEAVE_WORDS: Record<AccountLeaveReason, string> = {
  out: 'ran out of usage',
  'nearly-out': 'was nearly out of usage',
  'signed-out': 'was signed out',
};
