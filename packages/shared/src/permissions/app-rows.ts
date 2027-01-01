/**
 * The connected-app rows of the permissions list: how each is named in the saved record, and which
 * saved choice decides one call. Pure, so the gate and the page read the same answer.
 *
 * A row is saved as an ordinary action entry, `app_every.change` for every app or
 * `app_<account id>.change` for one account. A call may follow more than one row, when nothing says
 * which it belongs to; the strictest answer wins, and a row with nothing saved never counts as
 * Allowed.
 *
 * @module shared/permissions/app-rows
 */
import type { AgentPermissions, PermissionState } from './permission-schemas.js';
import { ownState, type PermissionConfigInput } from './resolve-permission.js';

/** What a connected-app row covers. */
export const APP_ROW_KINDS = ['read', 'change', 'send', 'delete', 'spend'] as const;

/** One of {@link APP_ROW_KINDS}. */
export type AppRowKind = (typeof APP_ROW_KINDS)[number];

/** The rows that apply to every connected app. */
export const EVERY_APP = 'every';

/** An account id that can name rows. Any other shape gets none, and follows every app's. */
const ACCOUNT_ID = /^[a-z0-9]+$/;

/**
 * The saved entry's name for one row, or `undefined` for an account whose id can't name one.
 *
 * @param account - A connected account's id, or {@link EVERY_APP}.
 * @param kind - What the row covers.
 */
export function appRowId(account: string, kind: AppRowKind): string | undefined {
  const id = account.toLowerCase();
  // An account may not pass itself off as every app.
  if (!ACCOUNT_ID.test(id) || (id === EVERY_APP && account !== EVERY_APP)) return undefined;
  return `app_${id}.${kind}`;
}

/**
 * The saved entry that turns off the 60-second wait before high-risk app actions: Allowed means they
 * start at once. Everyone's only, and anything but Allowed leaves the wait on.
 */
export const SKIP_WAIT_ID = 'app_every.skip_wait';

const ROW_ID = new RegExp(`^app_[a-z0-9]+\\.(?:${APP_ROW_KINDS.join('|')})$`);

/**
 * Whether a saved entry is one of the connected-app rows, or the wait's.
 *
 * @param id - The entry's name.
 */
export function isAppRowEntry(id: string): boolean {
  return id === SKIP_WAIT_ID || ROW_ID.test(id);
}

/**
 * Whether an Allowed high-risk app action waits 60 seconds first, where anyone can cancel it.
 *
 * @param config - The install's permission config.
 */
export function highRiskAppActionsWait(config: PermissionConfigInput): boolean {
  return ownState(config.defaults.actions, SKIP_WAIT_ID) !== 'allowed';
}

/** The saved choice that decides one row. */
export interface AppRowChoice {
  /** The row it was asked about. */
  readonly kind: AppRowKind;
  /** The saved answer. */
  readonly state: PermissionState;
  /** Saved for this one agent, or for everyone. */
  readonly savedFor: 'agent' | 'everyone';
  /** The entry that holds it. */
  readonly entryId: string;
}

/** What a saved choice is looked up in. */
export interface AppRowLookup {
  /** The install's permission config. */
  config: PermissionConfigInput;
  /** The calling agent's own choices; absent for a caller with no agent named. */
  agent?: AgentPermissions;
  /** The connected account the call uses. */
  account: string;
}

/**
 * The saved choice for one row, or `undefined` with nothing saved. First match wins: this agent on
 * this account, this agent on every app, everyone on this account, everyone on every app.
 *
 * @param lookup - The saved choices, and the account.
 * @param kind - The row.
 */
export function appRowChoice(lookup: AppRowLookup, kind: AppRowKind): AppRowChoice | undefined {
  const entries = [appRowId(lookup.account, kind), appRowId(EVERY_APP, kind)];
  const saved = [
    ['agent', lookup.agent?.actions],
    ['everyone', lookup.config.defaults.actions],
  ] as const;
  for (const [savedFor, actions] of saved) {
    for (const entryId of entries) {
      const state = ownState(actions, entryId);
      if (state && entryId) return { kind, state, savedFor, entryId };
    }
  }
  return undefined;
}

/** What the saved choices say of one call. */
export type AppCallAnswer =
  /** Nothing saved decides it: today's rules do. */
  | { readonly state: 'unsaved' }
  /** A saved choice refuses it or asks a person. `by` is the row that decided. */
  | { readonly state: 'blocked' | 'ask'; readonly by: AppRowChoice }
  /** Every row it follows is Allowed. `by` holds one choice for each. */
  | { readonly state: 'allowed'; readonly by: readonly AppRowChoice[] };

/**
 * The strictest saved answer over every row a call follows. Allowed needs all of them: one row with
 * nothing saved leaves the call to today's rules.
 *
 * Spending is never Allowed from here, because the monthly limit decides that. It only makes a paid
 * call stricter.
 *
 * @param lookup - The saved choices, and the account.
 * @param call - The rows the call follows, and whether it costs money.
 */
export function appCallAnswer(
  lookup: AppRowLookup,
  call: { rows: readonly AppRowKind[]; paid: boolean }
): AppCallAnswer {
  const choices = call.rows.map((kind) => appRowChoice(lookup, kind));
  const spend = call.paid ? appRowChoice(lookup, 'spend') : undefined;
  for (const state of ['blocked', 'ask'] as const) {
    const by = [...choices, spend].find((choice) => choice?.state === state);
    if (by) return { state, by };
  }
  const allowed = choices.filter((choice) => choice !== undefined);
  if (allowed.length === 0 || allowed.length < choices.length) return { state: 'unsaved' };
  return { state: 'allowed', by: allowed };
}
