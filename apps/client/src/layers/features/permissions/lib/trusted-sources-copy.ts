/**
 * Every sentence the "Trusted sources" section shows (spec `fewer-asks` §7.2), in one place.
 *
 * @module features/permissions/lib/trusted-sources-copy
 */
import { TRUST_SOURCE_ACTION } from '@dorkos/shared/permissions';

// Said when a source is confirmed too, so they live with the confirm's words.
export {
  OUTSIDE_WRITERS_CONNECTION,
  OUTSIDE_WRITERS_HOST,
  OUTSIDE_WRITERS_MCP,
  REPO_SCOPE_COVERS,
  SCOPE_OTHER_WRITERS,
} from '@dorkos/shared/permissions';

/** The section's heading. */
export const TRUSTED_SOURCES_TITLE = 'Trusted sources';

/** The section's one line. */
export const TRUSTED_SOURCES_DESCRIPTION = 'Agents you made read these without asking first.';

/** The list with nothing on it. */
export const TRUSTED_SOURCES_EMPTY = 'Nothing trusted yet.';

/** The list couldn't be read, for a reason other than where this device is. */
export const TRUSTED_SOURCES_LOAD_ERROR = 'Couldn’t load trusted sources.';

/** The kinds a person can pick. */
export const TRUSTED_SOURCE_KIND_LABEL = {
  connection: 'Connected account',
  host: 'Website or code host',
  'local-path': 'Folder on this computer',
  'mcp-server': 'MCP server',
} as const;

/** An MCP entry stored with no endpoint: it matches nothing. */
export const MCP_ENTRY_UNBOUND = 'Added before addresses were checked. Remove it and add it again.';

/** The MCP server picker. */
export const TRUSTED_SOURCE_MCP_LABEL = 'Server';

/** The MCP server picker's placeholder. */
export const TRUSTED_SOURCE_MCP_PLACEHOLDER = 'Pick a server';

/** No MCP server to pick. */
export const TRUSTED_SOURCE_NO_MCP_SERVERS =
  'No MCP servers yet. Servers your agents can use show up here.';

/** The MCP servers couldn't be read. */
export const TRUSTED_SOURCE_MCP_LOAD_ERROR = 'Couldn’t load MCP servers.';

/** No MCP server picked. */
export const TRUSTED_SOURCE_PICK_MCP = 'Pick a server first.';

/** What trusting a picked server binds to. A Security Must: said plainly. */
export const MCP_ENDPOINT_BOUND = 'Trusted only while it runs exactly as shown here.';

/** A launcher that fetches its code at start. A Security Must: said plainly. */
export const MCP_ENDPOINT_UNPINNED =
  'Not pinned to a version, so new code it downloads stays trusted.';

/** The rows of a picked server's endpoint. */
export const MCP_ENDPOINT_LABEL = {
  url: 'Address',
  command: 'Command',
  args: 'Arguments',
  cwd: 'Folder',
  env: 'Variables',
  origin: 'Set up in',
} as const;

/** An empty endpoint row. */
export const MCP_ENDPOINT_NONE = 'None';

/** The variables row says their values stay hidden. */
export const MCP_ENDPOINT_ENV_HIDDEN = 'Values not shown.';

/** Where a picked server's config came from. */
export const MCP_ORIGIN_LABEL = {
  global: 'DorkOS, for every agent',
  project: 'The agent’s .mcp.json',
  plugin: 'A plugin',
  injected: 'DorkOS, for this agent',
  other: 'Settings outside DorkOS',
} as const;

/** Under an entry reads no longer count as trusted; Linear is the one app this happens to. */
export const LINEAR_TRUST_ENDED =
  'Counts as outside text since agents were allowed to update Linear without asking.';

/** The kind picker's accessible name. */
export const TRUSTED_SOURCE_KIND_PICKER = 'Kind of source';

/** The connected-account picker. */
export const TRUSTED_SOURCE_ACCOUNT_LABEL = 'Account';

/** The account picker's placeholder. */
export const TRUSTED_SOURCE_ACCOUNT_PLACEHOLDER = 'Pick an account';

/** No account to pick. */
export const TRUSTED_SOURCE_NO_ACCOUNTS = 'No connected accounts yet.';

/** The connected accounts couldn't be read. */
export const TRUSTED_SOURCE_ACCOUNTS_LOAD_ERROR = 'Couldn’t load your accounts.';

/** A failed read's retry button. */
export const TRUSTED_SOURCE_TRY_AGAIN = 'Try again';

/** Under the add control while the owner's confirmation, then the fresh list, is pending. */
export const TRUSTED_SOURCE_WAITING = 'Waiting for your OK.';

/** The Undo on the toast after a remove. */
export const TRUSTED_SOURCE_UNDO = 'Undo';

/** The optional field that narrows an account to one place, by app. */
export const TRUSTED_SOURCE_SCOPE_LABEL = {
  linear: 'Team (optional)',
  github: 'Repo (optional)',
  slack: 'Channel ID (optional)',
} as const;

/** The team picker's choice that narrows nothing. */
export const TRUSTED_SOURCE_WHOLE_ACCOUNT = 'Whole account';

/** The team picker opened from a card: nothing is picked for the person. */
export const TRUSTED_SOURCE_SCOPE_PLACEHOLDER = 'Pick a team or the whole account';

/** No agent can read the account, so its teams can't be listed. */
export const TRUSTED_SOURCE_TEAMS_NO_READER =
  'No agent can see this account’s teams, so trust the whole account.';

/** The account's teams couldn't be read. */
export const TRUSTED_SOURCE_TEAMS_LOAD_ERROR = 'Couldn’t load teams.';

/** The account has no teams. */
export const TRUSTED_SOURCE_TEAMS_EMPTY = 'This account has no teams.';

/** Where to find a Slack channel's ID. */
export const TRUSTED_SOURCE_SLACK_CHANNEL_HELP =
  'In Slack, open the channel’s details. The ID is at the bottom.';

/** A typed repo that isn't one. */
export const TRUSTED_SOURCE_BAD_REPO = 'Enter a repo like owner/name, or paste its link.';

/** A typed channel that isn't a channel id. */
export const TRUSTED_SOURCE_BAD_CHANNEL =
  'Enter a channel ID like C0123ABCD, or paste the channel’s link.';

/** A team that couldn't be used. */
export const TRUSTED_SOURCE_PICK_TEAM = 'Pick a team from the list.';

/** The host field. */
export const TRUSTED_SOURCE_HOST_LABEL = 'Host';

/** The owner-or-repo field, shown only for a code host. */
export const TRUSTED_SOURCE_PATH_LABEL = 'Owner or repo (optional)';

/** The folder field. */
export const TRUSTED_SOURCE_FOLDER_LABEL = 'Folder path';

/** The add button. */
export const TRUSTED_SOURCE_ADD = TRUST_SOURCE_ACTION;

/** The remove button. */
export const TRUSTED_SOURCE_REMOVE = 'Stop trusting';

/** A host that isn't one. */
export const TRUSTED_SOURCE_BAD_HOST = 'Enter a host like example.com.';

/** An owner or repo that isn't one. */
export const TRUSTED_SOURCE_BAD_PATH = 'Enter an owner, or owner/repo.';

/** A folder that isn't a full path. */
export const TRUSTED_SOURCE_BAD_FOLDER = 'Enter a full path that starts with /.';

/** No account picked. */
export const TRUSTED_SOURCE_PICK_ACCOUNT = 'Pick an account first.';

/**
 * The remove button's accessible name.
 *
 * @param label - The entry's label.
 */
export function trustedSourceRemoveLabel(label: string): string {
  return `Stop trusting ${label}`;
}

/**
 * The toast after a remove.
 *
 * @param label - The entry's label.
 */
export function trustedSourceRemoved(label: string): string {
  return `Stopped trusting ${label}.`;
}
