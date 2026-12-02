/**
 * Which agents wait on which account, as the client reads it (DOR-3115). A
 * slice of the `Transport` (`transport-slices.ts`).
 *
 * @module shared/transport-account-waits
 */
import type { AccountWaits } from './run-schemas.js';

/** Read the agents whose runs wait for an account with room. */
export interface AccountWaitsTransport {
  /**
   * Every account with agents waiting on it: runs that wait as `account_out`,
   * by the account each would use (`GET /api/runs/account-waits`). Only a
   * person may read it; rejects with the server's `message` and `status`.
   */
  getAccountWaits(): Promise<AccountWaits>;
}
