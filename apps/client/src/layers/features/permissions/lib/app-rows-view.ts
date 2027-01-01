/**
 * What the Connected apps group shows, worked out from the server's answer: the words for each row,
 * and what a search or "Show changes" leaves of an app. Pure, so Everyone's list and one agent's
 * list cannot say or count it two ways.
 *
 * @module features/permissions/lib/app-rows-view
 */
import type { AppRowEntry, AppRows, PermissionState } from '@dorkos/shared/permissions';
import { RUNS_WITHOUT_ASKING, STATE_LABEL } from './permission-copy';
import { matchesQuery, type ListFilter } from './permission-list-view';

type RowKind = AppRowEntry['kind'];

/** What each row is called. */
export const APP_ROW_TITLE: Record<RowKind, string> = {
  read: 'Read',
  change: 'Add and change',
  send: 'Send or share',
  delete: 'Delete',
  spend: 'Spend money',
};

/** With nothing saved, how a chat's level changes the answer. */
export const APP_ROW_LEVEL: Record<NonNullable<AppRowEntry['level']>, string> = {
  'below-full-asks': 'Chats below Full autonomy still ask.',
  'full-runs': 'Chats on Full autonomy don’t ask.',
  'full-asks-when-risky': 'On Full autonomy, only high-risk actions ask.',
};

/** Said on a closed app that shows Ask, while some of its rows don't always ask. */
export const FULL_ASKS_LESS = 'Chats on Full autonomy ask less.';

/** Said once under each open app. */
export const TWO_ROWS = 'An action that fits two rows follows the stricter one.';

/** Names what the line above is about, so nobody reads Delete as only deletes. */
export const TWO_ROWS_LIKE = 'Examples: money, keys, people and raw queries.';

/** Said on an Allowed row the wait covers, while devices on the network are let in. */
export const NETWORK_STILL_ASKS =
  'High-risk actions below Full autonomy still ask, because devices on your network are let in.';

/** The switch for the wait. */
export const WAIT_LABEL = 'Wait 60 seconds before high-risk actions';

/** What the wait is for. */
export const WAIT_DESCRIPTION = 'Like deletes and some sends, so you have time to cancel.';

/** Said while the wait is off. */
export const WAIT_OFF = 'Rows you haven’t set still wait.';

/** One app of the group: every app together, or one connected account. */
export interface ListedApp {
  /** The row's id: `every`, or the connection's. */
  readonly id: string;
  /** Its name, with the account's when that says more. */
  readonly label: string;
  readonly rows: readonly AppRowEntry[];
}

/** Every app as the group's first row. */
export function everyApp(apps: AppRows): ListedApp {
  return { id: 'every', label: 'Every app', rows: apps.every };
}

/** Each connected account, in the server's order. */
export function listedAccounts(apps: AppRows): ListedApp[] {
  return apps.accounts.map(({ connectionId, app, account, rows }) => ({
    id: connectionId,
    label: account.toLowerCase() === app.toLowerCase() ? app : `${app} (${account})`,
    rows,
  }));
}

/**
 * The rows of one app that stay on the page, or `null` when the app itself goes.
 *
 * @param app - The app.
 * @param filter - What is narrowing the list.
 */
export function visibleAppRows(app: ListedApp, filter: ListFilter): readonly AppRowEntry[] | null {
  const rows = filter.onlyChanges ? app.rows.filter((row) => row.own !== null) : app.rows;
  if (filter.onlyChanges && rows.length === 0) return null;
  const query = filter.query.trim();
  if (!query || matchesQuery(app.label, query)) return rows;
  const named = rows.filter((row) =>
    matchesQuery(`${app.label} ${APP_ROW_TITLE[row.kind]}`, query)
  );
  return named.length > 0 ? named : null;
}

/**
 * Whether the wait's switch stays on the page.
 *
 * @param apps - The server's answer.
 * @param filter - What is narrowing the list.
 */
export function showsWait(apps: AppRows, filter: ListFilter): boolean {
  if (filter.onlyChanges && apps.waits) return false;
  return matchesQuery(`${WAIT_LABEL} ${WAIT_DESCRIPTION}`, filter.query.trim());
}

/** How many rows of an app have a choice of their own. */
export function ownRowCount(app: ListedApp): number {
  return app.rows.filter((row) => row.own !== null).length;
}

/** The line under an app's name. */
export function appDescription(app: ListedApp): string {
  if (app.id === 'every') return 'New apps start here. Apps below follow it.';
  const own = ownRowCount(app);
  if (own === 0) return 'Follows Every app';
  return own === app.rows.length
    ? `${rowsSet(own)}.`
    : `${rowsSet(own)}. The rest follow Every app.`;
}

/**
 * "2 rows set": how many rows of an app have a choice of their own.
 *
 * @param own - How many.
 */
export function rowsSet(own: number): string {
  return `${own} ${own === 1 ? 'row' : 'rows'} set`;
}

/** The rows an app's own switch covers: all but Spend money, which its limit decides. */
export function switchedRows(app: ListedApp): AppRowEntry[] {
  return app.rows.filter((row) => row.kind !== 'spend');
}

/** The one choice every row in the list shows, or `undefined` when they differ. */
export function sharedChoice(rows: readonly AppRowEntry[]): PermissionState | undefined {
  const [first] = rows;
  return first && rows.every((row) => row.shows === first.shows) ? first.shows : undefined;
}

/** The rows Allow would change: not Allowed yet, or not for every chat. */
export function rowsToAllow(rows: readonly AppRowEntry[]): AppRowEntry[] {
  return rows.filter((row) => row.shows !== 'allowed' || row.level === 'below-full-asks');
}

/** What a row does before Allow is saved on it, in words. */
export function beforeAllow(row: AppRowEntry): string {
  return row.level === 'below-full-asks' ? 'Asks below Full autonomy' : STATE_LABEL[row.shows];
}

/** "Allow 3 actions": what the confirm step's title and button say. */
export function allowActions(count: number): string {
  return `Allow ${count} ${count === 1 ? 'action' : 'actions'}`;
}

/** Said in the confirm step for every app together. */
const NEW_APPS_TOO = 'This includes apps you connect later.';

/** Said when a row changed while the confirm step was open. */
export const LIST_CHANGED = 'This list changed. Check it again.';

/**
 * What the confirm step says under its list.
 *
 * @param rows - The rows it lists.
 * @param networkOpen - Devices on the network are let in.
 * @param everyApp - The rows are for every app together.
 */
export function allowNotes(
  rows: readonly AppRowEntry[],
  networkOpen: boolean,
  everyApp: boolean
): string[] {
  const keeping = new Set(rows.flatMap((row) => row.differs.map((agent) => agent.agentId))).size;
  return [
    ...(everyApp ? [NEW_APPS_TOO] : []),
    ...(rows.some((row) => row.kind !== 'read') ? [RUNS_WITHOUT_ASKING] : []),
    ...(networkOpen && rows.some(({ kind }) => kind === 'send' || kind === 'delete')
      ? [NETWORK_STILL_ASKS]
      : []),
    ...(keeping === 0
      ? []
      : [
          keeping === 1
            ? '1 agent keeps its own choice.'
            : `${keeping} agents keep their own choice.`,
        ]),
  ];
}

/**
 * The note after an app's own switch changed its rows.
 *
 * @param count - How many rows changed.
 * @param next - What they were set to.
 */
export function savedNote(count: number, next: PermissionState): string {
  const one = count === 1;
  const actions = one ? '1 action' : `${count} actions`;
  if (next === 'ask') return `${actions} ${one ? 'asks' : 'ask'} now.`;
  return `${actions} ${one ? 'is' : 'are'} ${STATE_LABEL[next]} now.`;
}
