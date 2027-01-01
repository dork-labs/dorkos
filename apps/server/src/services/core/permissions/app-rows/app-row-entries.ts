/**
 * The connected-app rows as the permission service knows them: which entries may be saved, what the
 * history calls them, and how each stands for everyone or for one agent.
 *
 * @module services/core/permissions/app-rows/app-row-entries
 */
import {
  APP_ROW_KINDS,
  EVERY_APP,
  SKIP_WAIT_ID,
  appRowChoice,
  appRowId,
  highRiskAppActionsWait,
  ownState,
  presetTableFor,
  trustPosture,
  type AgentPermissions,
  type AppRowChoice,
  type AppRowEntry,
  type AppRowKind,
  type AppRows,
  type PermissionConfigInput,
  type PermissionState,
} from '@dorkos/shared/permissions';
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import type { PermissionActionInfo } from '../permission-service-deps.js';

/** One connected account, as the rows name it. */
interface AppAccount {
  /** The connection's id. */
  readonly connectionId: string;
  /** The app's name. */
  readonly app: string;
  /** What the person calls the account. */
  readonly account: string;
  /** Whether the app has actions that cost money. */
  readonly paid: boolean;
}

/** What the rows read of the server beyond the saved choices. */
export interface AppRowSources {
  /** The accounts connected now. */
  readonly accounts: () => readonly AppAccount[];
  /** Whether devices on the network are let in over plain `http`. */
  readonly networkOpen: () => boolean;
  /** Whether the owner made the agent, so what is Allowed for everyone counts for it. */
  readonly ownerMade: (agentId: string) => boolean;
}

/** What each row covers, as the history says it. */
const KIND_TITLE: Record<AppRowKind, string> = {
  read: 'Read',
  change: 'Add and change',
  send: 'Send or share',
  delete: 'Delete',
  spend: 'Spend money',
};

/** An account as the history names it: the app, and the account when it has a name of its own. */
function accountName({ app, account }: AppAccount): string {
  return account.toLowerCase() === app.toLowerCase() ? app : `${app} (${account})`;
}

/** The kinds an account has rows for. */
function kindsOf(account: AppAccount): readonly AppRowKind[] {
  return account.paid ? APP_ROW_KINDS : APP_ROW_KINDS.filter((kind) => kind !== 'spend');
}

function info(id: string, title: string): PermissionActionInfo {
  return { id, title, tier: 'act', area: 'connections', appRow: true };
}

/**
 * Every row entry a choice may be saved on now.
 *
 * @param sources - What the rows read of the server; absent, there are none.
 */
export function appRowEntries(sources: AppRowSources | undefined): PermissionActionInfo[] {
  if (!sources) return [];
  const rows = (account: string, name: string, kinds: readonly AppRowKind[]) =>
    kinds.flatMap((kind) => {
      const id = appRowId(account, kind);
      return id ? [info(id, `${name}: ${KIND_TITLE[kind]}`)] : [];
    });
  return [
    ...rows(EVERY_APP, 'Every app', APP_ROW_KINDS),
    info(SKIP_WAIT_ID, 'High-risk app actions without the 60-second wait'),
    ...sources
      .accounts()
      .flatMap((account) => rows(account.connectionId, accountName(account), kindsOf(account))),
  ];
}

/** Who the rows are shown for. */
export interface AppRowsView {
  config: PermissionConfigInput;
  /** Where a chat starts at this layer: the global stop, or the agent's. */
  stop: PermissionStop | null;
  /** One agent's page. */
  agent?: { id: string; choices: AgentPermissions };
  /** Everyone's page: every agent with choices of its own. */
  others?: readonly { id: string; name: string; permissions: AgentPermissions }[];
}

/** What a row does with nothing saved: the preset at the level a chat starts at, and the other. */
function unsaved(
  { config, stop }: AppRowsView,
  kind: AppRowKind
): Pick<AppRowEntry, 'shows' | 'level'> {
  // The monthly limit decides spending.
  if (kind === 'spend') return { shows: 'allowed' };
  const careful = trustPosture(config.preset) !== 'trusted';
  // A high-risk action runs unasked at Full autonomy only on Trusted.
  const risky = careful && (kind === 'send' || kind === 'delete');
  const starts = stop ?? presetTableFor(config.preset).filesStop;
  if (starts === 'autonomy' && !risky) return { shows: 'allowed', level: 'below-full-asks' };
  if (risky && kind === 'delete') return { shows: 'ask' };
  return { shows: 'ask', level: risky ? 'full-asks-when-risky' : 'full-runs' };
}

/** Where a saved choice was made, seen from one row. */
function fromOf(choice: AppRowChoice, account: string): AppRowEntry['from'] {
  const every = choice.entryId !== appRowId(account, choice.kind);
  if (choice.savedFor === 'agent') return every ? 'agent-every-app' : 'agent';
  return every ? 'everyone-every-app' : 'everyone';
}

/**
 * The rows as one page shows them.
 *
 * @param sources - What the rows read of the server.
 * @param view - Who they are shown for.
 */
export function appRowsView(sources: AppRowSources, view: AppRowsView): AppRows {
  const { config, agent, others = [] } = view;
  const ownerMade = agent === undefined || sources.ownerMade(agent.id);
  const everyones = (account: string, kind: AppRowKind) => {
    const choice = appRowChoice({ config, account }, kind);
    // An Allowed for everyone counts only for an agent the owner made.
    return choice?.state === 'allowed' && !ownerMade ? undefined : choice;
  };
  const row = (account: string, kind: AppRowKind): AppRowEntry[] => {
    const id = appRowId(account, kind);
    if (!id) return [];
    const theirs = agent && appRowChoice({ config, account, agent: agent.choices }, kind);
    const everyone = everyones(account, kind);
    const choice = theirs?.savedFor === 'agent' ? theirs : everyone;
    const today = unsaved(view, kind);
    const own: PermissionState | null =
      ownState(agent ? agent.choices.actions : config.defaults.actions, id) ?? null;
    const shows = choice?.state ?? today.shows;
    return [
      {
        id,
        kind,
        own,
        ...(choice ? { shows, from: fromOf(choice, account) } : { ...today, from: 'preset' }),
        ...(agent ? { everyone: everyone?.state ?? today.shows } : {}),
        differs: others.flatMap(({ id: agentId, name: agentName, permissions }) => {
          const its = appRowChoice({ config, account, agent: permissions }, kind);
          return its?.savedFor === 'agent' && its.state !== shows
            ? [{ agentId, agentName, state: its.state, entryId: its.entryId }]
            : [];
        }),
      },
    ];
  };
  return {
    every: APP_ROW_KINDS.flatMap((kind) => row(EVERY_APP, kind)),
    accounts: sources.accounts().map((account) => ({
      connectionId: account.connectionId,
      app: account.app,
      account: account.account,
      rows: kindsOf(account).flatMap((kind) => row(account.connectionId, kind)),
    })),
    waits: highRiskAppActionsWait(config),
    networkOpen: sources.networkOpen(),
  };
}
