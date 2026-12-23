/**
 * Every sentence the "Trusted sources" section shows (spec `fewer-asks` §7.2), in one place.
 *
 * @module features/permissions/lib/trusted-sources-copy
 */

/** The section's heading. */
export const TRUSTED_SOURCES_TITLE = 'Trusted sources';

/** The section's one line. */
export const TRUSTED_SOURCES_DESCRIPTION =
  'Reading these doesn’t make agents ask first. Only agents you made use this list.';

/** The list with nothing on it. */
export const TRUSTED_SOURCES_EMPTY = 'Nothing trusted yet.';

/** The list couldn't be read, for a reason other than where this device is. */
export const TRUSTED_SOURCES_LOAD_ERROR = 'Couldn’t load trusted sources.';

/** The kinds a person can pick, and the one they can't yet. */
export const TRUSTED_SOURCE_KIND_LABEL = {
  connection: 'Connected account',
  host: 'Website or code host',
  'local-path': 'Folder on this computer',
  'mcp-server': 'MCP server',
} as const;

/** Why the MCP server kind can't be picked. A Security Must: said plainly. */
export const MCP_SERVERS_NOT_YET = 'MCP servers can’t be trusted yet.';

/** A host or a code host's repos can take text from outside the team. */
export const OUTSIDE_WRITERS_HOST = 'Public repos and pages accept text from anyone.';

/** A connected account can take text from outside the team. */
export const OUTSIDE_WRITERS_CONNECTION =
  'Shared teams and channels in an app may include people outside your team.';

/** The kind picker's accessible name. */
export const TRUSTED_SOURCE_KIND_PICKER = 'Kind of source';

/** The connected-account picker. */
export const TRUSTED_SOURCE_ACCOUNT_LABEL = 'Account';

/** The account picker's placeholder. */
export const TRUSTED_SOURCE_ACCOUNT_PLACEHOLDER = 'Pick an account';

/** No account to pick. */
export const TRUSTED_SOURCE_NO_ACCOUNTS = 'No connected accounts yet.';

/** The host field. */
export const TRUSTED_SOURCE_HOST_LABEL = 'Host';

/** The owner-or-repo field, shown only for a code host. */
export const TRUSTED_SOURCE_PATH_LABEL = 'Owner or repo (optional)';

/** The folder field. */
export const TRUSTED_SOURCE_FOLDER_LABEL = 'Folder path';

/** The add button. */
export const TRUSTED_SOURCE_ADD = 'Trust source';

/** The remove button. */
export const TRUSTED_SOURCE_REMOVE = 'Remove';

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
