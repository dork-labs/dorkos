/**
 * Two account folders signed in to one Claude login share one plan, so they
 * share one set of usage bars (DOR-3115).
 *
 * @module entities/runtime/lib/same-login
 */

/** One account row, as far as finding its login twin needs. */
export interface SameLoginRow {
  accountId: string;
  path: string;
  /** The server's opaque key for the row's login; absent when it can't be read. */
  login?: string;
  /** Whether the row draws usage bars of its own: any row that is not signed out. */
  showsBars: boolean;
}

/**
 * The row listed before this one on the same login whose bars stand for both,
 * or `null` when this row is the first on its login, or its login is unknown.
 *
 * @param rows - Every account row, in the order the list shows them.
 * @param accountId - The row asking.
 */
export function firstOnSameLogin(
  rows: readonly SameLoginRow[],
  accountId: string
): SameLoginRow | null {
  // "Before" is list order. The server's sign-in list and the Runs on list
  // both keep registered rows in config order with Main last, so they agree.
  const login = rows.find((row) => row.accountId === accountId)?.login;
  if (!login) return null;
  for (const row of rows) {
    if (row.accountId === accountId) return null;
    if (row.showsBars && row.login === login) return row;
  }
  return null;
}
