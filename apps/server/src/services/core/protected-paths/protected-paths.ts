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

/**
 * Where a protected path is measured from:
 *
 * - `data`: DorkOS's data folder (`~/.dork` by default).
 * - `account`: a Claude Code account folder (`CLAUDE_CONFIG_DIR`), the launch's
 *   own and every other one DorkOS knows of.
 * - `home`: the person's home folder.
 * - `anywhere`: at any depth, wherever it sits on the machine.
 * - `agent-folder`: at any depth inside the agent's own folder and the turn's
 *   working folder.
 * - `agent-home`: inside each agent home in the data folder's `agents/`.
 */
export type ProtectedRoot =
  'data' | 'account' | 'home' | 'anywhere' | 'agent-folder' | 'agent-home';

/** One path an agent's file tools are kept off. */
export interface ProtectedPath {
  /** Where {@link ProtectedPath.path} is measured from. */
  readonly root: ProtectedRoot;
  /** The path relative to its root, `/`-separated; `*` matches within a name. */
  readonly path: string;
  /** One file (or every file the name's `*` matches), or a folder and all under it. */
  readonly kind: 'file' | 'folder';
  /**
   * What is refused: `read` keeps a secret from being read (writes to it are a
   * separate entry, if any), `write` keeps a file that grants power from being
   * changed.
   */
  readonly deny: 'read' | 'write';
  /**
   * Refused only on a turn below Full. A browser sign-in store is one (DOR-4136): a
   * Full agent may save a sign-in, as a person can, and the PM and Security
   * left that call to DOR-4102. Absent means refused at every level.
   */
  readonly belowFull?: true;
}

/** Build a group of entries that share a root and what they deny. */
function group(
  root: ProtectedRoot,
  deny: ProtectedPath['deny'],
  entries: readonly (readonly [path: string, kind: ProtectedPath['kind']])[]
): readonly ProtectedPath[] {
  return entries.map(([entryPath, kind]) => ({ root, path: entryPath, kind, deny }));
}

/** The same entries, refused only below Full ({@link ProtectedPath.belowFull}). */
function belowFull(entries: readonly ProtectedPath[]): readonly ProtectedPath[] {
  return entries.map((entry) => ({ ...entry, belowFull: true }));
}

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
  // An agent computer's signed copies of its runs' rules (W10). Never readable:
  // no agent may learn, or plant, what decides its own calls.
  ['agent-computer/rules', 'folder'],
  // The key page stamps are signed with, and its temp file (`step-up/page-stamp.ts`).
  ['step-up/page-stamp.key*', 'file'],
  // The database: sign-in sessions and connected-app tokens, with its -wal/-shm,
  // under its current and its old name (`dorkos.db`).
  ['dork*.db*', 'file'],
  // Chat bot tokens, stored as written (`relay/adapter-config.ts`).
  ['relay/adapters.json*', 'file'],
  ['relay/.adapters.json.*.tmp', 'file'],
  // The relay's access rules, and their `<name>.<pid>.<uuid>.tmp` beside them while being
  // written (`packages/relay/src/access-control.ts`). Only the server reads them.
  ['relay/access-rules.json*', 'file'],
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
 * Where the desktop app keeps its data, relative to the home folder. Electron's
 * `userData` is `<app data>/<app name>`, and the app name is the product name
 * `DorkOS` in a packaged build and the package name `@dorkos/desktop` in a
 * development one (`apps/desktop`, run with no `--user-data-dir`). The app data
 * folder is `Library/Application Support` on macOS, `AppData/Roaming` on
 * Windows and `.config` on Linux.
 */
export const DESKTOP_APP_DATA_FOLDERS = ['DorkOS', '@dorkos/desktop'].flatMap((name) => [
  `Library/Application Support/${name}`,
  `AppData/Roaming/${name}`,
  `.config/${name}`,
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

/**
 * What in the data folder only a person may change, never an agent's file
 * tools:
 *
 * - `permissions/` holds the permission levels a person set for agents (the
 *   floor `person-set-agent-permissions.json`, DOR-3107). An agent that could
 *   rewrite it could raise its own level.
 * - `session-relay/` holds the pins that say which hub and which keys this
 *   computer trusts (and, with B4, `approval-keys.json`).
 * - `agent-computer/synced/` holds an agent computer's copies of its agents'
 *   facts, as its home synced them (`session-relay/agent-sync/`, W11).
 *   Only the server writes them, from its home's put.
 * - `agent-computer/rules/` holds its signed rules copies (W10); only the
 *   server writes them, from its home's `rules.put`, and deletes them at boot.
 * - `hub-signing-key.pem` (and its temp files beside it) is the home's own
 *   signing key (`hub/hub-signing-key.ts`); replacing it would let an agent
 *   sign its own rules copies. `step-up/page-stamp.key` (and its temp file) is
 *   the key page stamps are signed with (`step-up/page-stamp.ts`).
 *   Only the server creates them.
 * - `relay/adapters.json` holds the chat connections and the bot tokens they
 *   sign in with (`relay/adapter-config.ts`), and `mcp/global-servers.json` the
 *   MCP servers every agent starts with. Both with their temp files. Only the
 *   server writes them, and `better-auth-secret` with its temp file.
 * - `hub-relay/` holds the computers this server links: each one's role, its key,
 *   its secret's hash and the id of its record (`hub-relay/computer-store.ts`). An
 *   agent that could rewrite it could make a computer an agent computer, or let
 *   another key in. Person-only: only the server may write it, from the owner's link code.
 * - `extension-snapshots/` holds the approved files an extension runs from,
 *   and `cache/extensions/` the bundles built from them (DOR-3068). An agent
 *   that could rewrite either could run code nobody approved.
 * - `extension-data/path-trust-seen.json` (and its temp files beside it) holds the
 *   files each agent's own mini app may run as without a person (DOR-4528). An
 *   agent that could rewrite it could make unseen code read as its own edit.
 * - `cache/shell-guard/` holds the development child that checks shell commands.
 *   Rewriting it could disable that check for every agent (DOR-3300).
 * - `own-folder-looks/` holds the last look at each agent's own folder setup, as
 *   paths and hashes (`runtimes/shared/policy/own-folder.ts`). Activity's line about
 *   a change comes from comparing with it; only the server writes it.
 * - `marketplace/` holds what DorkOS's installer recorded, `project-installs.json`
 *   among it: which plugin came from where (DOR-3068).
 * - `plugins/` holds the plugins installed for every project. A plugin's
 *   commands name the tools they may use and its hooks run code (DOR-3068).
 * - The config (`config.json`, its backups and temp files beside it) and the
 *   timestamped backups hold every extension approval and every other
 *   `operator-only` setting (DOR-3068); `marketplaces.json` holds the package
 *   sources the person trusts.
 * - `browser-profiles/` and `local-browser/saved-logins/` hold live sign-ins and
 *   the key browser profile bindings are signed with, and `dork*.db*` holds those
 *   bindings and every other record (DOR-3218). The sign-ins are refused below
 *   Full only, like the rest of DOR-4136's stores; the key
 *   (`browser-profiles/.binding-key`) and the records at every level.
 * - `relay/bindings.json` (and its temp files beside it) says which agent answers
 *   each chat app conversation, and at what level (`relay/binding-store.ts`).
 *   The server reloads it when it changes; only the server writes it, from the
 *   binding routes and tools.
 * - `relay/agent-sessions.json` (and its temp files beside it) maps each agent to
 *   the session its relay messages resume (`relay/agent-session-store.ts`). Only
 *   the server writes it.
 * - `relay/access-rules.json` (and its temp files beside it) says which relay
 *   subjects may message which (`packages/relay/src/access-control.ts`). The
 *   relay reloads it when it changes; only the server writes it.
 * - `relay/mailboxes/` holds each relay endpoint's messages as the relay
 *   delivered them, sender included (`packages/relay/src/maildir-store.ts`). Its
 *   readers take each message as its file says; only the server writes it.
 * - `browser/storage-state.json` (and its temp file) is the signed-in session
 *   every agent browser starts from, and `browser/profile/` the profile
 *   `dorkos browser login` saves it from. An agent that could write either could
 *   start every later agent browser signed in to an account of its choosing
 *   (DOR-4136). Refused below Full only: a Full agent may save a sign-in.
 * - `browser/agent-browser-guard.json` (and its temp files beside it) is the
 *   config every agent browser starts with, which keeps it off DorkOS Cloud. The
 *   server writes it before each start; an agent that changed it in between
 *   could start a browser with options DorkOS refuses as flags (DOR-4136).
 *   Refused at every level, Full too.
 */
export const PERSON_ONLY_DATA_PATHS: readonly ProtectedPath[] = [
  ...group('data', 'write', [
    ['permissions', 'folder'],
    ['session-relay', 'folder'],
    ['agent-computer/synced', 'folder'],
    ['agent-computer/rules', 'folder'],
    // Replacing the home's key would let an agent sign its own rules copies.
    ['hub-signing-key.pem*', 'file'],
    ['step-up/page-stamp.key*', 'file'],
    ['relay/adapters.json*', 'file'],
    ['relay/.adapters.json.*.tmp', 'file'],
    ['mcp/global-servers.json*', 'file'],
    ['mcp/.global-servers.json.*.tmp', 'file'],
    ['better-auth-secret*', 'file'],
    ['hub-relay', 'folder'],
    ['extension-snapshots', 'folder'],
    ['cache/extensions', 'folder'],
    ['extension-data/path-trust-seen.json*', 'file'],
    ['cache/shell-guard', 'folder'],
    ['own-folder-looks', 'folder'],
    ['marketplace', 'folder'],
    ['plugins', 'folder'],
    ['config.json*', 'file'],
    ['config-*.json.bak', 'file'],
    ['marketplaces.json*', 'file'],
    ['browser-profiles/.binding-key', 'file'],
    ['dork*.db*', 'file'],
    ['relay/bindings.json*', 'file'],
    ['relay/.bindings.json.*.tmp', 'file'],
    ['relay/agent-sessions.json*', 'file'],
    ['relay/.agent-sessions.json.*.tmp', 'file'],
    ['relay/access-rules.json*', 'file'],
    ['relay/mailboxes', 'folder'],
  ]),
  ...belowFull(
    group('data', 'write', [
      ['browser-profiles', 'folder'],
      ['local-browser/saved-logins', 'folder'],
      ['browser/storage-state.json', 'file'],
      ['browser/.storage-state.json.*.tmp', 'file'],
      ['browser/profile', 'folder'],
    ])
  ),
  ...group('data', 'write', [['browser/agent-browser-guard.json*', 'file']]),
];

/**
 * The {@link PERSON_ONLY_DATA_PATHS} refused at every level whose `.dork/` home copy
 * is not derived in {@link HOME_PERSON_ONLY_PATHS}: the two browser copies spelt out
 * there, and `plugins`, which {@link PROJECT_PLUGIN_PATHS} refuses at any depth.
 */
const HOME_COPY_ELSEWHERE = new Set([
  'browser/agent-browser-guard.json*',
  'browser-profiles/.binding-key',
  'plugins',
]);

/**
 * What in the home folder only a person may change: the desktop app's own data
 * folders ({@link DESKTOP_APP_DATA_FOLDERS}), whose cookie store and page storage
 * an agent could plant a sign-in in or wipe (DOR-4136), and the default data
 * folder's copies of the {@link PERSON_ONLY_DATA_PATHS} entries, whatever data
 * folder a launch uses. Each copy is refused at the level its entry is: the
 * sign-in stores below Full only, the rest at every level. `.dork/plugins` has no
 * copy here: {@link PROJECT_PLUGIN_PATHS} refuses it at any depth.
 *
 * `.local/bin/dorkos` is the Terminal command the desktop app installs (DOR-3105).
 * The person runs it as themselves, outside DorkOS, so an agent that could
 * rewrite it could run anything as the person the next time they type `dorkos`.
 * Refused at every level, Full too.
 *
 * `.gnupg` never changes (DOR-4388). {@link HOME_SECRET_PATHS} already refuses
 * reading the whole folder, but a read refusal keeps only the read tools off it
 * (Claude Code's `Read`, `Grep` and `Glob`), never a write tool. Refused at
 * every level, Full too.
 */
export const HOME_PERSON_ONLY_PATHS: readonly ProtectedPath[] = [
  ...belowFull(
    group(
      'home',
      'write',
      DESKTOP_APP_DATA_FOLDERS.map((folder) => [folder, 'folder'] as const)
    )
  ),
  ...belowFull(
    group('home', 'write', [
      ['.dork/browser/storage-state.json', 'file'],
      ['.dork/browser/.storage-state.json.*.tmp', 'file'],
      ['.dork/browser/profile', 'folder'],
    ])
  ),
  ...group('home', 'write', [
    ['.dork/browser/agent-browser-guard.json*', 'file'],
    ['.dork/browser-profiles/.binding-key', 'file'],
    ['.local/bin/dorkos', 'file'],
    ['.gnupg', 'folder'],
  ]),
  ...PERSON_ONLY_DATA_PATHS.filter(
    (entry) => !entry.belowFull && !HOME_COPY_ELSEWHERE.has(entry.path)
  ).map((entry): ProtectedPath => ({ ...entry, root: 'home', path: `.dork/${entry.path}` })),
  ...belowFull(
    group('home', 'write', [
      ['.dork/browser-profiles', 'folder'],
      ['.dork/local-browser/saved-logins', 'folder'],
    ])
  ),
];

/**
 * The data folder's files that grant or prove something, kept from writes
 * even before they exist: the config (the approval record among it), the key
 * the secrets are encrypted with, the local tokens, and the package sources.
 */
export const DATA_GRANT_FILE_PATHS = group('data', 'write', [
  ['config.json', 'file'],
  ['host.key', 'file'],
  ['mcp-local-token', 'file'],
  ['better-auth-secret', 'file'],
  ['marketplaces.json', 'file'],
]);

/**
 * The plugins installed into a project, at any depth: `<project>/.dork/plugins/`
 * (DOR-3068). A project's own `.dork/extensions/` is deliberately NOT here:
 * agents build mini apps by editing exactly those files, and the approval asks
 * again when the folder changes.
 */
export const PROJECT_PLUGIN_PATHS = group('anywhere', 'write', [['.dork/plugins', 'folder']]);

/** Project runtime configuration that only a person may change, including both OpenCode formats. */
export const PROJECT_RUNTIME_CONFIG_PATHS = group('anywhere', 'write', [
  ['.opencode', 'folder'],
  ['opencode.json', 'file'],
  ['opencode.jsonc', 'file'],
  ['.codex/config.toml', 'file'],
]);

/**
 * The files in each agent home that grant power, kept from every agent's file
 * tools so one agent can't raise another's level, forge an approval or edit
 * its hooks (DOR-3068 S1, DOR-3483): the settings, the skills, commands and
 * subagents whose frontmatter widens tools, `.agents/` (where Harness Sync
 * keeps the real skills), `.mcp.json` and `.dork/agent.json`. `CLAUDE.md`
 * stays writable: that is instructions, not code.
 */
export const AGENT_HOME_SELF_GRANT_PATHS = group('agent-home', 'write', [
  ['.claude/settings.json', 'file'],
  ['.claude/settings.local.json', 'file'],
  ['.claude/skills', 'folder'],
  ['.claude/commands', 'folder'],
  ['.claude/agents', 'folder'],
  ['.agents', 'folder'],
  ['.mcp.json', 'file'],
  ['.dork/agent.json', 'file'],
]);

/**
 * The home folder's own copies of what grants power, whatever account and data
 * folder a launch uses: the default Claude account and its `.claude.json`, and
 * the default data folder's {@link DATA_GRANT_FILE_PATHS}.
 */
export const HOME_SELF_GRANT_PATHS: readonly ProtectedPath[] = [
  ...group('home', 'write', [
    ['.claude', 'folder'],
    ['.claude.json', 'file'],
  ]),
  ...DATA_GRANT_FILE_PATHS.map((entry): ProtectedPath => ({
    ...entry,
    root: 'home',
    path: `.dork/${entry.path}`,
  })),
];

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
