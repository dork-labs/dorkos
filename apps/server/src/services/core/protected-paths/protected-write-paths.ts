/**
 * The protected-write lists: what in the data folder, the home folder, each
 * project and each agent home only a person may change. Part of the one list
 * every runtime reads (`protected-paths.ts`, which re-exports these and says how
 * an entry is shaped); the tests pin each list.
 *
 * @module services/core/protected-paths/protected-write-paths
 */
import {
  belowFull,
  DESKTOP_APP_DATA_FOLDERS,
  group,
  type ProtectedPath,
} from './protected-path-entry.js';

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
 * - `hub-signing-key.pem` (and its temp files beside it) is the home's own
 *   signing key (`hub/hub-signing-key.ts`), and `step-up/page-stamp.key` (and
 *   its temp file) the key page stamps are signed with (`step-up/page-stamp.ts`).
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
  ...group('home', 'write', [
    ['.dork/permissions', 'folder'],
    ['.dork/session-relay', 'folder'],
    ['.dork/agent-computer/synced', 'folder'],
    ['.dork/hub-signing-key.pem*', 'file'],
    ['.dork/step-up/page-stamp.key*', 'file'],
    ['.dork/relay/adapters.json*', 'file'],
    ['.dork/relay/.adapters.json.*.tmp', 'file'],
    ['.dork/mcp/global-servers.json*', 'file'],
    ['.dork/mcp/.global-servers.json.*.tmp', 'file'],
    ['.dork/better-auth-secret*', 'file'],
    ['.dork/hub-relay', 'folder'],
    ['.dork/extension-snapshots', 'folder'],
    ['.dork/cache/extensions', 'folder'],
    ['.dork/extension-data/path-trust-seen.json*', 'file'],
    ['.dork/cache/shell-guard', 'folder'],
    ['.dork/marketplace', 'folder'],
    ['.dork/config.json*', 'file'],
    ['.dork/config-*.json.bak', 'file'],
    ['.dork/marketplaces.json*', 'file'],
    ['.dork/dork*.db*', 'file'],
    ['.dork/relay/bindings.json*', 'file'],
    ['.dork/relay/.bindings.json.*.tmp', 'file'],
    ['.dork/relay/agent-sessions.json*', 'file'],
    ['.dork/relay/.agent-sessions.json.*.tmp', 'file'],
  ]),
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
