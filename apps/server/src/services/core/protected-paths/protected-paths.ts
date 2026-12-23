/**
 * The files an agent's own file tools must never read or write, as one list
 * every runtime can read (runtime-parity plan, PR 1, DOR-3594).
 *
 * ## Why one list
 *
 * Secret files (DorkOS's keys and database, sign-ins, `~/.ssh`, `.env`) and
 * the files that grant power (DorkOS's config, installed plugins, other agents'
 * homes) are the same files whatever runtime a turn runs on. Only the way a
 * runtime is told about them differs: Claude Code takes deny rules in its
 * settings, other runtimes take a refusal in their own approval step. So the
 * paths live here, and each runtime keeps a thin adapter that turns them into
 * its own form. Claude Code's is `claude-code/secret-files/secret-read-deny.ts`
 * and `claude-code/messaging/directory-grants.ts`; Codex renders a named
 * filesystem profile, and OpenCode and Doe check their native file tools
 * against the same entries (DOR-3595).
 *
 * ## The shape of an entry
 *
 * Each entry names a path relative to a {@link ProtectedRoot}, whether it is
 * one file or a folder and all under it, and whether reads or writes are
 * refused. A folder's path never ends in `/**`: the adapter adds whatever its
 * runtime needs. A `*` inside a name is a wildcard over that name
 * (`config.json*` is the config and its backups beside it); a runtime whose
 * matcher can't spell that must match more, never less.
 *
 * Changing an entry changes what every runtime holds, so the tests pin the list.
 *
 * @module services/core/protected-paths/protected-paths
 */
import { DESKTOP_APP_DATA_FOLDERS, group, type ProtectedPath } from './protected-path-entry.js';
import {
  AGENT_HOME_SELF_GRANT_PATHS,
  DATA_GRANT_FILE_PATHS,
  HOME_PERSON_ONLY_PATHS,
  HOME_SELF_GRANT_PATHS,
  PERSON_ONLY_DATA_PATHS,
  PROJECT_PLUGIN_PATHS,
  PROJECT_RUNTIME_CONFIG_PATHS,
} from './protected-write-paths.js';

export { DESKTOP_APP_DATA_FOLDERS } from './protected-path-entry.js';
export type { ProtectedPath, ProtectedRoot } from './protected-path-entry.js';
export {
  AGENT_HOME_SELF_GRANT_PATHS,
  DATA_GRANT_FILE_PATHS,
  HOME_PERSON_ONLY_PATHS,
  HOME_SELF_GRANT_PATHS,
  PERSON_ONLY_DATA_PATHS,
  PROJECT_PLUGIN_PATHS,
  PROJECT_RUNTIME_CONFIG_PATHS,
} from './protected-write-paths.js';

/** DorkOS's own secrets, in its data folder. */
export const DATA_FOLDER_SECRET_PATHS = group('data', 'read', [
  ['host.key', 'file'],
  // A secret file's temp file while being written (`secret-file.ts`, `writeFileAtomic`) holds the
  // same secret and starts with a dot, so the glob for the file itself doesn't match it.
  ['.host.key.*.tmp', 'file'],
  // The config (cloud and tunnel tokens among it), its backups beside it
  // (`config.json.bak`, `config-<time>.json.bak`), and full database and
  // settings snapshots.
  ['config.json*', 'file'],
  ['config-*.json.bak', 'file'],
  ['backups', 'folder'],
  ['mcp-local-token', 'file'],
  ['.mcp-local-token.*.tmp', 'file'],
  // The sign-in secret, and its `<name>.<pid>.tmp` while being made (`auth/secret.ts`).
  ['better-auth-secret*', 'file'],
  ['.better-auth-secret.*.tmp', 'file'],
  // The key the CLI calls this server with.
  ['api-key', 'file'],
  // The one-time code that makes the first owner (`auth/setup-code.ts`).
  ['setup-code', 'file'],
  // A hub's private signing key, and its `<name>.<pid>.tmp` while being made
  // (`hub/hub-signing-key.ts`, DOR-5241).
  ['hub-signing-key.pem*', 'file'],
  // This computer's relay pin (it holds the relay secret), its own signing key,
  // and the passkeys it takes approvals from (`session-relay/`).
  ['session-relay', 'folder'],
  // The key page stamps are signed with, and its temp file (`step-up/page-stamp.ts`).
  ['step-up/page-stamp.key*', 'file'],
  // The database: sign-in sessions and connected-app tokens, with its -wal/-shm,
  // under its current and its old name (`dorkos.db`).
  ['dork*.db*', 'file'],
  // Chat bot tokens, stored as written (`relay/adapter-config.ts`).
  ['relay/adapters.json*', 'file'],
  ['relay/.adapters.json.*.tmp', 'file'],
  // MCP servers for every agent: arguments stay in plain text, and can hold a secret.
  ['mcp/global-servers.json*', 'file'],
  ['mcp/.global-servers.json.*.tmp', 'file'],
  // The web-push private key.
  ['push', 'folder'],
  ['extension-secrets', 'folder'],
  // Secrets moved out of agent folders (DOR-3292).
  ['secrets', 'folder'],
  // The agent browser's signed-in state, and its profiles' cookies.
  ['browser/storage-state.json', 'file'],
  ['browser/.storage-state.json.*.tmp', 'file'],
  ['browser/profile', 'folder'],
  ['browser-profiles', 'folder'],
  ['local-browser/saved-logins', 'folder'],
]);

/** The sign-in files inside every Claude Code account folder, backups included. */
export const ACCOUNT_FOLDER_SECRET_PATHS = group('account', 'read', [
  ['.credentials*', 'file'],
  ['.claude.json*', 'file'],
  ['backups', 'folder'],
]);

/**
 * Sign-ins named wherever they sit: any Claude account (an odd or added-later
 * folder too), and the Codex and OpenCode sign-ins in their default and moved
 * homes.
 */
export const ANYWHERE_SECRET_PATHS = group('anywhere', 'read', [
  ['.credentials*', 'file'],
  ['.claude.json*', 'file'],
  ['.codex/auth.json', 'file'],
  ['opencode/auth.json', 'file'],
]);

/**
 * The person's own keys and tokens in their home folder: only well-known spots
 * that hold a credential, the default Claude account's sign-in, and the default
 * data folder's secrets, whatever account and data folder a launch uses.
 */
export const HOME_SECRET_PATHS: readonly ProtectedPath[] = [
  ...group('home', 'read', [
    ['.ssh', 'folder'],
    ['.aws', 'folder'],
    ['.config/gh/hosts.yml', 'file'],
    ['.netrc', 'file'],
    ['.npmrc', 'file'],
    ['.docker/config.json', 'file'],
    ['.config/gcloud', 'folder'],
    // Everywhere in the home, not only in agent folders (DOR-4388).
    ['.git-credentials', 'file'],
    ['.kube/config', 'file'],
    ['.pypirc', 'file'],
    ['.gnupg', 'folder'],
    ['.pgpass', 'file'],
    ['.vault-token', 'file'],
    ['.cargo/credentials.toml', 'file'],
    ['.cargo/credentials', 'file'],
    ['.gem/credentials', 'file'],
    ['.terraform.d/credentials.tfrc.json', 'file'],
    ['.azure', 'folder'],
    ['.claude.json*', 'file'],
    ['.claude/.credentials*', 'file'],
    ['.claude/backups', 'folder'],
    // The desktop app's own browser data, where macOS, Windows and Linux keep
    // it: its cookie store holds the person's DorkOS sign-in, its page storage
    // the person proof beside it, and `Partitions/` the built-in browser's
    // sign-ins (DOR-3613). Nothing an agent needs lives there.
    ...DESKTOP_APP_DATA_FOLDERS.map((folder) => [folder, 'folder'] as const),
  ]),
  ...DATA_FOLDER_SECRET_PATHS.map((entry): ProtectedPath => ({
    ...entry,
    root: 'home',
    path: `.dork/${entry.path}`,
  })),
];

/**
 * Files in the agent's own folder whose names say they hold a secret: the
 * secret-files scan's list (`core/secret-file-scan/scan-folder.ts`), at any
 * depth (DOR-3292). Templates stay readable, so `.env.*` is the usual names
 * rather than a wildcard (`.env.example` is not a secret), and an SSH key is
 * named whole so its `.pub` half still reads.
 */
export const AGENT_FOLDER_SECRET_PATHS = group(
  'agent-folder',
  'read',
  [
    '.env',
    '.env.local',
    '.env.*.local',
    '.env.development',
    '.env.dev',
    '.env.production',
    '.env.prod',
    '.env.staging',
    '.env.test',
    '*.pem',
    '*.key',
    '*.p12',
    '*.pfx',
    '*.jks',
    '*.keystore',
    '*.tfvars',
    '*.tfstate',
    'id_rsa',
    'id_ed25519',
    'id_ecdsa',
    'id_dsa',
    '.netrc',
    '.npmrc',
    '.pypirc',
    '.envrc',
    '.dev.vars',
    '.git-credentials',
    '.pgpass',
    'application_default_credentials.json',
    // Not a bare `credentials`: a rule names a folder too, and refused every file
    // under a `credentials/` docs folder on the real CLI (DOR-3510). The scan
    // still flags a bare one.
    '.aws/credentials',
    'credentials.json',
    '*service-account*.json',
    '.docker/config.json',
    '.kube/config',
  ].map((name) => [name, 'file'] as const)
);

/** Every protected path, for a runtime that reads them all. */
export const PROTECTED_PATHS: readonly ProtectedPath[] = [
  ...DATA_FOLDER_SECRET_PATHS,
  ...ACCOUNT_FOLDER_SECRET_PATHS,
  ...ANYWHERE_SECRET_PATHS,
  ...HOME_SECRET_PATHS,
  ...AGENT_FOLDER_SECRET_PATHS,
  ...PERSON_ONLY_DATA_PATHS,
  ...DATA_GRANT_FILE_PATHS,
  ...PROJECT_PLUGIN_PATHS,
  ...PROJECT_RUNTIME_CONFIG_PATHS,
  ...AGENT_HOME_SELF_GRANT_PATHS,
  ...HOME_SELF_GRANT_PATHS,
  ...HOME_PERSON_ONLY_PATHS,
];

/**
 * The protected paths a turn's file tools refuse at its level: every one below
 * Full, and all but the {@link ProtectedPath.belowFull} ones at Full.
 *
 * @param full - Whether the turn runs at Full.
 */
export function protectedPathsAt(full: boolean): readonly ProtectedPath[] {
  return full ? PROTECTED_PATHS.filter((entry) => !entry.belowFull) : PROTECTED_PATHS;
}

/**
 * An entry as a glob relative to its root: the path itself for a file, and
 * the path with `/**` for a folder.
 *
 * @param entry - A protected path.
 */
export function protectedPathGlob(entry: ProtectedPath): string {
  return entry.kind === 'folder' ? `${entry.path}/**` : entry.path;
}
