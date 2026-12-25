import { describe, it, expect } from 'vitest';
import {
  ACCOUNT_FOLDER_SECRET_PATHS,
  AGENT_FOLDER_SECRET_PATHS,
  AGENT_HOME_SELF_GRANT_PATHS,
  ANYWHERE_SECRET_PATHS,
  DATA_FOLDER_SECRET_PATHS,
  DATA_GRANT_FILE_PATHS,
  HOME_PERSON_ONLY_PATHS,
  HOME_SECRET_PATHS,
  HOME_SELF_GRANT_PATHS,
  PERSON_ONLY_DATA_PATHS,
  PROJECT_PLUGIN_PATHS,
  PROJECT_RUNTIME_CONFIG_PATHS,
  PROTECTED_PATHS,
  protectedPathGlob,
  type ProtectedPath,
} from '../protected-paths.js';

const globs = (entries: readonly ProtectedPath[]) => entries.map(protectedPathGlob);

describe('protected paths', () => {
  it('is well formed: relative, no trailing glob on a folder, no duplicates', () => {
    for (const entry of PROTECTED_PATHS) {
      expect(entry.path).not.toMatch(/^[/~]/);
      expect(entry.path).not.toMatch(/\/$/);
      if (entry.kind === 'folder') expect(entry.path).not.toMatch(/\*\*$/);
      expect(['read', 'write']).toContain(entry.deny);
    }
    const keys = PROTECTED_PATHS.map((e) => `${e.root}|${e.deny}|${e.kind}|${e.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keeps secrets from reads and grant files from writes', () => {
    const reads = [
      DATA_FOLDER_SECRET_PATHS,
      ACCOUNT_FOLDER_SECRET_PATHS,
      ANYWHERE_SECRET_PATHS,
      HOME_SECRET_PATHS,
      AGENT_FOLDER_SECRET_PATHS,
    ].flat();
    const writes = [
      PERSON_ONLY_DATA_PATHS,
      DATA_GRANT_FILE_PATHS,
      PROJECT_PLUGIN_PATHS,
      PROJECT_RUNTIME_CONFIG_PATHS,
      AGENT_HOME_SELF_GRANT_PATHS,
      HOME_SELF_GRANT_PATHS,
      HOME_PERSON_ONLY_PATHS,
    ].flat();
    expect(reads.every((e) => e.deny === 'read')).toBe(true);
    expect(writes.every((e) => e.deny === 'write')).toBe(true);
    expect(PROTECTED_PATHS).toHaveLength(reads.length + writes.length);
  });

  it('spells a folder with /** and a file as named', () => {
    expect(protectedPathGlob({ root: 'data', path: 'push', kind: 'folder', deny: 'read' })).toBe(
      'push/**'
    );
    expect(
      protectedPathGlob({ root: 'data', path: 'config.json*', kind: 'file', deny: 'read' })
    ).toBe('config.json*');
  });

  // `writeFileAtomic` and `secret-file.ts` write `.<name>.<pid>.<uuid>.tmp` beside the file, with
  // the same secrets in it, and a glob for the file itself doesn't match that name.
  it.each([
    'host.key',
    'mcp-local-token',
    'better-auth-secret',
    'relay/adapters.json',
    'mcp/global-servers.json',
    'browser/storage-state.json',
  ])('covers the temp file of %s', (file) => {
    const slash = file.lastIndexOf('/');
    const temp = `${file.slice(0, slash + 1)}.${file.slice(slash + 1)}.123.made-up-uuid.tmp`;
    const matches = globs(DATA_FOLDER_SECRET_PATHS).some((glob) =>
      new RegExp(`^${glob.replace(/\./g, '\\.').replace(/\*/g, '[^/]*')}$`).test(temp)
    );
    expect(matches).toBe(true);
  });

  // The list is security policy for every runtime: a change here is a change in
  // what every agent can read or write, so it has to be made on purpose.
  it('pins the secret-read lists', () => {
    expect(globs(DATA_FOLDER_SECRET_PATHS)).toEqual([
      'host.key',
      '.host.key.*.tmp',
      'config.json*',
      'config-*.json.bak',
      'backups/**',
      'mcp-local-token',
      '.mcp-local-token.*.tmp',
      'better-auth-secret*',
      '.better-auth-secret.*.tmp',
      'api-key',
      'setup-code',
      'hub-signing-key.pem*',
      'session-relay/**',
      'agent-computer/rules/**',
      'step-up/page-stamp.key*',
      'dork*.db*',
      'relay/adapters.json*',
      'relay/.adapters.json.*.tmp',
      'relay/access-rules.json*',
      'mcp/global-servers.json*',
      'mcp/.global-servers.json.*.tmp',
      'push/**',
      'extension-secrets/**',
      'secrets/**',
      'browser/storage-state.json',
      'browser/.storage-state.json.*.tmp',
      'browser/profile/**',
      'browser-profiles/**',
      'local-browser/saved-logins/**',
    ]);
    expect(globs(ACCOUNT_FOLDER_SECRET_PATHS)).toEqual([
      '.credentials*',
      '.claude.json*',
      'backups/**',
    ]);
    expect(globs(ANYWHERE_SECRET_PATHS)).toEqual([
      '.credentials*',
      '.claude.json*',
      '.codex/auth.json',
      'opencode/auth.json',
    ]);
    expect(globs(HOME_SECRET_PATHS)).toEqual([
      '.ssh/**',
      '.aws/**',
      '.config/gh/hosts.yml',
      '.netrc',
      '.npmrc',
      '.docker/config.json',
      '.config/gcloud/**',
      '.git-credentials',
      '.kube/config',
      '.pypirc',
      '.gnupg/**',
      '.pgpass',
      '.vault-token',
      '.cargo/credentials.toml',
      '.cargo/credentials',
      '.gem/credentials',
      '.terraform.d/credentials.tfrc.json',
      '.azure/**',
      '.claude.json*',
      '.claude/.credentials*',
      '.claude/backups/**',
      'Library/Application Support/DorkOS/**',
      'AppData/Roaming/DorkOS/**',
      '.config/DorkOS/**',
      'Library/Application Support/@dorkos/desktop/**',
      'AppData/Roaming/@dorkos/desktop/**',
      '.config/@dorkos/desktop/**',
      ...globs(DATA_FOLDER_SECRET_PATHS).map((glob) => `.dork/${glob}`),
    ]);
    expect(globs(AGENT_FOLDER_SECRET_PATHS)).toContain('.env');
    expect(globs(AGENT_FOLDER_SECRET_PATHS)).not.toContain('.env.example');
    expect(AGENT_FOLDER_SECRET_PATHS).toHaveLength(34);
  });

  it('pins the protected-write lists', () => {
    expect(globs(PERSON_ONLY_DATA_PATHS)).toEqual([
      'permissions/**',
      'session-relay/**',
      'agent-computer/synced/**',
      'agent-computer/rules/**',
      'hub-signing-key.pem*',
      'step-up/page-stamp.key*',
      'relay/adapters.json*',
      'relay/.adapters.json.*.tmp',
      'mcp/global-servers.json*',
      'mcp/.global-servers.json.*.tmp',
      'better-auth-secret*',
      'hub-relay/**',
      'extension-snapshots/**',
      'cache/extensions/**',
      'extension-data/path-trust-seen.json*',
      'cache/shell-guard/**',
      'own-folder-looks/**',
      'marketplace/**',
      'plugins/**',
      'config.json*',
      'config-*.json.bak',
      'marketplaces.json*',
      'browser-profiles/.binding-key',
      'dork*.db*',
      'relay/bindings.json*',
      'relay/.bindings.json.*.tmp',
      'relay/agent-sessions.json*',
      'relay/.agent-sessions.json.*.tmp',
      'relay/access-rules.json*',
      'relay/mailboxes/**',
      'browser-profiles/**',
      'local-browser/saved-logins/**',
      'browser/storage-state.json',
      'browser/.storage-state.json.*.tmp',
      'browser/profile/**',
      'browser/agent-browser-guard.json*',
    ]);
    // Below Full only: the sign-in stores, never the key, the records or the guard config.
    expect(globs(PERSON_ONLY_DATA_PATHS.filter((entry) => entry.belowFull))).toEqual([
      'browser-profiles/**',
      'local-browser/saved-logins/**',
      'browser/storage-state.json',
      'browser/.storage-state.json.*.tmp',
      'browser/profile/**',
    ]);
    // DOR-4136: the browser sign-in stores no agent may plant a cookie in.
    expect(globs(HOME_PERSON_ONLY_PATHS)).toEqual([
      'Library/Application Support/DorkOS/**',
      'AppData/Roaming/DorkOS/**',
      '.config/DorkOS/**',
      'Library/Application Support/@dorkos/desktop/**',
      'AppData/Roaming/@dorkos/desktop/**',
      '.config/@dorkos/desktop/**',
      '.dork/browser/storage-state.json',
      '.dork/browser/.storage-state.json.*.tmp',
      '.dork/browser/profile/**',
      '.dork/browser/agent-browser-guard.json*',
      '.dork/browser-profiles/.binding-key',
      // DOR-3105: the Terminal command the person runs as themselves, at every level.
      '.local/bin/dorkos',
      '.gnupg/**',
      // The default data folder's copies of the data entries refused at every level.
      '.dork/permissions/**',
      '.dork/session-relay/**',
      '.dork/agent-computer/synced/**',
      '.dork/agent-computer/rules/**',
      '.dork/hub-signing-key.pem*',
      '.dork/step-up/page-stamp.key*',
      '.dork/relay/adapters.json*',
      '.dork/relay/.adapters.json.*.tmp',
      '.dork/mcp/global-servers.json*',
      '.dork/mcp/.global-servers.json.*.tmp',
      '.dork/better-auth-secret*',
      '.dork/hub-relay/**',
      '.dork/extension-snapshots/**',
      '.dork/cache/extensions/**',
      '.dork/extension-data/path-trust-seen.json*',
      '.dork/cache/shell-guard/**',
      '.dork/own-folder-looks/**',
      '.dork/marketplace/**',
      '.dork/config.json*',
      '.dork/config-*.json.bak',
      '.dork/marketplaces.json*',
      '.dork/dork*.db*',
      '.dork/relay/bindings.json*',
      '.dork/relay/.bindings.json.*.tmp',
      '.dork/relay/agent-sessions.json*',
      '.dork/relay/.agent-sessions.json.*.tmp',
      '.dork/relay/access-rules.json*',
      '.dork/relay/mailboxes/**',
      '.dork/browser-profiles/**',
      '.dork/local-browser/saved-logins/**',
    ]);
    expect(
      HOME_PERSON_ONLY_PATHS.find((entry) => entry.path === '.local/bin/dorkos')
    ).toMatchObject({ root: 'home', kind: 'file', deny: 'write' });
    expect(
      HOME_PERSON_ONLY_PATHS.find((entry) => entry.path === '.local/bin/dorkos')?.belowFull
    ).toBeFalsy();
    expect(globs(DATA_GRANT_FILE_PATHS)).toEqual([
      'config.json',
      'host.key',
      'mcp-local-token',
      'better-auth-secret',
      'marketplaces.json',
    ]);
    expect(globs(PROJECT_PLUGIN_PATHS)).toEqual(['.dork/plugins/**']);
    expect(globs(PROJECT_RUNTIME_CONFIG_PATHS)).toEqual([
      '.opencode/**',
      'opencode.json',
      'opencode.jsonc',
      '.codex/config.toml',
    ]);
    expect(globs(AGENT_HOME_SELF_GRANT_PATHS)).toEqual([
      '.claude/settings.json',
      '.claude/settings.local.json',
      '.claude/skills/**',
      '.claude/commands/**',
      '.claude/agents/**',
      '.agents/**',
      '.mcp.json',
      '.dork/agent.json',
    ]);
    expect(globs(HOME_SELF_GRANT_PATHS)).toEqual([
      '.claude/**',
      '.claude.json',
      '.dork/config.json',
      '.dork/host.key',
      '.dork/mcp-local-token',
      '.dork/better-auth-secret',
      '.dork/marketplaces.json',
    ]);
  });
});
