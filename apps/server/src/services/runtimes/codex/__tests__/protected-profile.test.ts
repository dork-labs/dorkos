import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { codexPermissionProfile, codexProtectedConfig } from '../policy/protected-profile.js';
import { buildLoadOverrides } from '../app-server/thread-loader.js';
import { PROTECTED_PATHS } from '../../../core/protected-paths/protected-paths.js';
import { renderedFiles, spelledOut } from './fixtures/codex-seatbelt-glob.js';
import { MARKETPLACE_INSTALL_SIBLING_MARKERS } from '@dorkos/shared/marketplace-schemas';

// This matrix pins rendering when all literal components exist. Missing-path
// behavior is exercised against a real throwaway tree in its dedicated suite.
beforeEach(() => {
  vi.spyOn(fs, 'lstatSync').mockImplementation((_file, options) =>
    typeof options === 'object' && options?.throwIfNoEntry === false ? undefined : ({} as fs.Stats)
  );
  vi.spyOn(fs, 'readdirSync').mockReturnValue([]);
});
afterEach(() => vi.restoreAllMocks());

const roots = {
  cwd: '/probe/desk',
  data: '/probe/data',
  home: '/probe/home',
  accounts: ['/probe/account'],
  agentFolders: ['/probe/desk'],
  agentHomes: ['/probe/agent'],
};
const filePolicy = { roots, writable: ['/probe/extra'] };
const tools = {
  agentTokenEnv: {},
  managed: { servers: {}, env: {} },
  dorkosTools: null,
  connectorTools: null,
  filePolicy,
};

describe.each(['default', 'acceptEdits', 'bypassPermissions'])(
  'Codex protected files at %s',
  (permissionMode) => {
    it('selects the same profile on start/resume without a legacy sandbox option', async () => {
      const settings = { permissionMode };
      const load = await buildLoadOverrides(
        { sessionId: 'profile-chat', cwd: roots.cwd, settings, tools },
        { threadKey: undefined, trust: undefined, realCwd: roots.cwd }
      );
      expect(load.permissions).toBe(codexPermissionProfile(settings));
      expect(load).not.toHaveProperty('sandbox');
      expect(load.config).toMatchObject(
        await codexProtectedConfig(roots.cwd, filePolicy, { permissionMode })
      );
    });

    it('names the selected profile as the config default, so a rebuild without the request keeps it', async () => {
      const settings = { permissionMode };
      const config = await codexProtectedConfig(roots.cwd, filePolicy, settings);
      const load = await buildLoadOverrides(
        { sessionId: 'profile-chat', cwd: roots.cwd, settings, tools },
        { threadKey: undefined, trust: undefined, realCwd: roots.cwd }
      );
      expect(config.default_permissions).toBe(codexPermissionProfile(settings));
      expect(Object.keys(config.permissions as object)).toEqual([config.default_permissions]);
      expect(load.config.default_permissions).toBe(load.permissions);
      expect(String(config.default_permissions)).not.toMatch(/^:/);
    });

    it('keeps secret reads and person-only writes refused even at Full', async () => {
      const config = await codexProtectedConfig(roots.cwd, filePolicy, { permissionMode });
      const profiles = config.permissions as Record<string, { filesystem: Record<string, string> }>;
      const files = spelledOut(profiles[codexPermissionProfile({ permissionMode })]!.filesystem);
      expect(files['/probe/data/host.key']).toBe('deny');
      expect(files['/probe/data/config.json']).toBe('deny');
      expect(files['/probe/home/.dork/config.json']).toBe('deny');
      expect(files['/probe/home/.claude.json']).toBe('deny');
      expect(files['/probe/data/permissions']).toBe('read');
      expect(files['/probe/agent/.dork/agent.json']).toBe('read');
      expect(files).not.toHaveProperty('/probe/data/agents/*/.dork/agent.json');
      expect(files['/probe/desk/**/.env']).toBe('deny');
      expect(files['/probe/home/**/.dork/plugins/**']).toBe('deny');
      for (const file of ['.opencode/**', 'opencode.json', 'opencode.jsonc', '.codex/config.toml'])
        expect(files['/probe/desk/**/' + file]).toBe('deny');
      expect(files).not.toHaveProperty('/probe/data/agents/*/.agents/**');
      expect(files['/probe/agent/.agents']).toBe('read');
    });

    // DOR-3105: rewriting the Terminal command would run Codex's code as the person the next
    // time they type `dorkos`. Codex may read it, never write it, even at Full.
    it('keeps the Terminal command read-only, even at Full', async () => {
      const config = await codexProtectedConfig(roots.cwd, filePolicy, { permissionMode });
      const profiles = config.permissions as Record<string, { filesystem: Record<string, string> }>;
      const files = spelledOut(profiles[codexPermissionProfile({ permissionMode })]!.filesystem);
      expect(files['/probe/home/.local/bin/dorkos']).toBe('read');
    });

    // DOR-3613: the person's DorkOS sign-in and the agent browser's cookies.
    it('keeps the desktop app’s data and the agent browser’s cookies from reads, even at Full', async () => {
      const config = await codexProtectedConfig(roots.cwd, filePolicy, { permissionMode });
      const profiles = config.permissions as Record<string, { filesystem: Record<string, string> }>;
      const files = spelledOut(profiles[codexPermissionProfile({ permissionMode })]!.filesystem);
      for (const folder of [
        '/probe/home/Library/Application Support/DorkOS',
        '/probe/home/AppData/Roaming/DorkOS',
        '/probe/home/.config/DorkOS',
        '/probe/data/browser/profile',
        '/probe/data/browser-profiles',
        '/probe/data/local-browser/saved-logins',
        '/probe/home/.dork/browser/profile',
      ])
        expect(files[folder], folder).toBe('deny');
      expect(files['/probe/data/browser/storage-state.json']).toBe('deny');
    });

    // DOR-5023: a held turn may not change a folder whose code runs with no click, at any level.
    it('lists a held turn’s held-only folders as read-only, and an unheld turn’s not at all', async () => {
      const held = ['/probe/desk/.dork/extensions', '/probe/work/sample-plugin'];
      const filesOf = async (policy: typeof filePolicy & { held?: string[] }) => {
        const config = await codexProtectedConfig(roots.cwd, policy, { permissionMode });
        const profiles = config.permissions as Record<
          string,
          { filesystem: Record<string, string> }
        >;
        return spelledOut(profiles[codexPermissionProfile({ permissionMode })]!.filesystem);
      };
      const files = await filesOf({ ...filePolicy, held });
      for (const folder of held) expect(files[folder], folder).toBe('read');
      const open = await filesOf(filePolicy);
      for (const folder of held) expect(open, folder).not.toHaveProperty([folder]);
    });

    // A grant on a held folder or inside it is at least as specific as its read-only entry.
    it('grants no workspace writes on or inside a held folder, and keeps one that contains it', async () => {
      const profileOf = async (policy: typeof filePolicy & { held?: string[] }) => {
        const config = await codexProtectedConfig(roots.cwd, policy, { permissionMode });
        return (config.permissions as Record<string, Record<string, unknown>>)[
          codexPermissionProfile({ permissionMode })
        ]!;
      };
      const standing = await profileOf({ ...filePolicy, held: ['/probe'] });
      expect(standing).not.toHaveProperty('workspace_roots');
      if (permissionMode !== 'bypassPermissions') expect(standing.extends).toBe(':read-only');
      const granted = await profileOf({ ...filePolicy, held: ['/probe/extra'] });
      const containing = await profileOf({ ...filePolicy, held: ['/probe/extra/sub'] });
      if (permissionMode === 'acceptEdits') {
        expect(granted.extends).toBe(':workspace');
        expect(granted.workspace_roots).toEqual({});
        expect(containing.extends).toBe(':workspace');
        expect(containing.workspace_roots).toEqual({ '/probe/extra': true });
      }
    });

    // macOS reads its globs as patterns and searches nothing (`shorten-mac-profile`).
    const searched = it.skipIf(process.platform === 'darwin');
    searched('renders every glob with a ripgrep suffix that survives a search root', async () => {
      const config = await codexProtectedConfig(roots.cwd, filePolicy, { permissionMode });
      const profiles = config.permissions as Record<string, { filesystem: Record<string, string> }>;
      const files = spelledOut(profiles[codexPermissionProfile({ permissionMode })]!.filesystem);
      // Mirror Codex's split_glob_pattern (0.180): the directory
      // before the first metacharacter is passed as an absolute search root.
      const offenders = Object.keys(files).flatMap((file) => {
        const first = file.search(/[*?[\]]/);
        if (first < 0) return [];
        const prefix = file.slice(0, first);
        const end = prefix.endsWith('/') ? prefix.length - 1 : prefix.lastIndexOf('/');
        const suffix = file.slice(end + 1);
        return suffix.includes('/') && !suffix.startsWith('**/') ? [{ file, suffix }] : [];
      });
      expect(offenders).toEqual([]);
    });

    it('prefixes every anywhere rule because bubblewrap refuses root /** globs', async () => {
      const config = await codexProtectedConfig(roots.cwd, filePolicy, { permissionMode });
      const profiles = config.permissions as Record<string, { filesystem: Record<string, string> }>;
      const files = spelledOut(profiles[codexPermissionProfile({ permissionMode })]!.filesystem);
      expect(Object.keys(files).some((file) => file.startsWith('/**'))).toBe(false);
      for (const prefix of [
        roots.home,
        roots.data,
        roots.cwd,
        ...filePolicy.writable,
        ...roots.agentFolders,
        ...roots.agentHomes,
        ...roots.accounts,
      ]) {
        for (const entry of PROTECTED_PATHS.filter((entry) => entry.root === 'anywhere')) {
          expect(files[`${prefix}/**/${entry.path}`]).toBe('deny');
          if (entry.kind === 'folder') expect(files[`${prefix}/**/${entry.path}/**`]).toBe('deny');
        }
      }
    });

    it('fails closed instead of dropping rules for a filesystem-root prefix', async () => {
      await expect(
        codexProtectedConfig(
          '/',
          { ...filePolicy, roots: { ...roots, cwd: '/' } },
          { permissionMode }
        )
      ).rejects.toThrow('Choose a folder inside it');
    });

    it('overrides only root-level automatic metadata masks, only at Full', async () => {
      const config = await codexProtectedConfig(roots.cwd, filePolicy, { permissionMode });
      const profiles = config.permissions as Record<string, { filesystem: Record<string, string> }>;
      const files = spelledOut(profiles[codexPermissionProfile({ permissionMode })]!.filesystem);
      const names = ['.git', '.agents', '.codex', '.aws'];
      const metadata = names.map((name) => path.join(path.parse(roots.cwd).root, name));
      for (const file of metadata) {
        if (permissionMode === 'bypassPermissions') expect(files[file]).toBe('write');
        else expect(files).not.toHaveProperty(file);
      }
      expect(Object.keys(files).filter((file) => files[file] === 'write')).toEqual(
        permissionMode === 'bypassPermissions' ? [':root', ...metadata] : []
      );
      for (const name of names) expect(files[path.join(roots.cwd, name)]).not.toBe('write');
    });
  }
);

// DOR-4136: other runtimes let a Full agent write a browser sign-in store. Codex
// can't: each store is a read secret too (DOR-3613), and Codex has no
// write-only access. This pins that, so a store that stops being a read secret
// shows up here before Codex's Full profile quietly differs from the rest.
describe('browser sign-in stores in the Codex profile', () => {
  it.each(['default', 'acceptEdits', 'bypassPermissions'])(
    'keeps every one shut at %s',
    async (permissionMode) => {
      const config = await codexProtectedConfig(roots.cwd, filePolicy, { permissionMode });
      const profiles = config.permissions as Record<string, { filesystem: Record<string, string> }>;
      const files = spelledOut(profiles[codexPermissionProfile({ permissionMode })]!.filesystem);
      for (const entry of PROTECTED_PATHS.filter((one) => one.belowFull)) {
        const store = `${entry.root === 'home' ? roots.home : roots.data}/${entry.path}`;
        expect(files[store], store).toBe('deny');
      }
    }
  );
});

describe('capturing agent homes', () => {
  it.each(['default', 'acceptEdits', 'bypassPermissions'])(
    'adds real unregistered folders as literal read-only homes at %s, without following links',
    async (permissionMode) => {
      vi.restoreAllMocks();
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-literal-homes-')));
      try {
        const data = path.join(root, 'data');
        const agents = path.join(data, 'agents');
        const home = path.join(agents, 'unregistered');
        const outside = path.join(root, 'outside');
        fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
        fs.mkdirSync(path.join(home, '.agents'), { recursive: true });
        fs.mkdirSync(outside);
        fs.symlinkSync(outside, path.join(agents, 'linked'), 'dir');
        fs.writeFileSync(path.join(agents, 'regular-file'), '');
        const copies = MARKETPLACE_INSTALL_SIBLING_MARKERS.map((marker) =>
          path.join(agents, `probe${marker}saved`)
        );
        for (const copy of copies) fs.mkdirSync(copy);
        const policy = { ...filePolicy, roots: { ...roots, data } };
        const config = await codexProtectedConfig(roots.cwd, policy, { permissionMode });
        const profiles = config.permissions as Record<
          string,
          { filesystem: Record<string, string> }
        >;
        const files = spelledOut(profiles[codexPermissionProfile({ permissionMode })]!.filesystem);
        // On macOS a place with nothing there is closed by a pattern, which can only deny.
        const nothingThere = process.platform === 'darwin' ? 'deny' : 'read';
        expect(files[path.join(home, '.claude', 'settings.json')]).toBe(nothingThere);
        expect(files[path.join(home, '.claude', 'skills')]).toBe(nothingThere);
        expect(files[path.join(home, '.agents')]).toBe('read');
        for (const copy of copies) {
          expect(files[copy]).toBe('read');
          expect(files).not.toHaveProperty(path.join(copy, '.claude'));
          expect(files).not.toHaveProperty(path.join(copy, '.agents'));
        }
        for (const ignored of ['linked', 'regular-file'])
          expect(
            Object.keys(files).some((file) => file.startsWith(path.join(agents, ignored)))
          ).toBe(false);
        expect(Object.keys(files).some((file) => file.startsWith(path.join(agents, '*')))).toBe(
          false
        );
        // Folder discovery must not expand or reshape any secret globs.
        expect(files[`${data}/**/.credentials*`]).toBe('deny');
        expect(files).not.toHaveProperty(`${home}/**/.credentials*`);

        const later = path.join(agents, 'created-after-render');
        expect(files).not.toHaveProperty(path.join(later, '.claude'));
        fs.mkdirSync(later);
        const next = await codexProtectedConfig(roots.cwd, policy, { permissionMode });
        // Missing descendants collapse at the first absent parent.
        expect(renderedFiles(next)[path.join(later, '.claude')]).toBe(nothingThere);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  );

  it('allows an absent agents folder', async () => {
    vi.mocked(fs.readdirSync).mockImplementation(() => {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    });
    await expect(codexProtectedConfig(roots.cwd, filePolicy)).resolves.toBeDefined();
  });

  it.each(['EACCES', 'ENOTDIR', 'EIO'])(
    'refuses an agents-folder enumeration error %s',
    async (code) => {
      const error = Object.assign(new Error('cannot enumerate'), { code });
      vi.mocked(fs.readdirSync).mockImplementation(() => {
        throw error;
      });
      await expect(codexProtectedConfig(roots.cwd, filePolicy)).rejects.toThrow(error);
    }
  );
});

describe('an obstructing file in another agent home', () => {
  it.each(
    ['default', 'acceptEdits', 'bypassPermissions'].flatMap((permissionMode) =>
      ['.claude', '.dork'].map((name) => ({ permissionMode, name }))
    )
  )(
    'keeps A’s $name read-only for B, but refuses A, at $permissionMode',
    async ({ permissionMode, name }) => {
      vi.restoreAllMocks();
      const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'codex-isolated-refusal-'))
      );
      try {
        const data = path.join(root, 'data');
        const home = path.join(root, 'home');
        const a = path.join(data, 'agents', 'a');
        const b = path.join(data, 'agents', 'b');
        const project = path.join(root, 'project');
        for (const dir of [a, b, home, project]) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(a, name), 'PERSON-empty-looking-file');
        const policy = {
          roots: {
            cwd: project,
            home,
            data,
            accounts: [],
            agentFolders: [b, project],
            agentHomes: [b],
          },
          writable: [project, a],
        };
        const config = await codexProtectedConfig(project, policy, { permissionMode });
        const profiles = config.permissions as Record<
          string,
          { filesystem: Record<string, string> }
        >;
        const files = spelledOut(profiles[codexPermissionProfile({ permissionMode })]!.filesystem);
        const blocked = path.join(a, name);
        expect(files[blocked]).toBe('read');
        expect(Object.keys(files).some((file) => file.startsWith(blocked + '/'))).toBe(false);
        expect(fs.readFileSync(blocked, 'utf8')).toBe('PERSON-empty-looking-file');
        // A's own home remains in agentFolders even when its cwd is elsewhere.
        await expect(
          codexProtectedConfig(
            project,
            {
              ...policy,
              roots: { ...policy.roots, agentFolders: [a, project], agentHomes: [a] },
            },
            { permissionMode }
          )
        ).rejects.toThrow(expect.objectContaining({ blockingPath: path.join(a, name) }));
        const alias = path.join(root, 'alias-a');
        fs.symlinkSync(a, alias);
        await expect(
          codexProtectedConfig(
            alias,
            {
              ...policy,
              roots: { ...policy.roots, cwd: alias, agentFolders: [alias], agentHomes: [a] },
            },
            { permissionMode }
          )
        ).rejects.toThrow(expect.objectContaining({ blockingPath: path.join(a, name) }));
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  );
});
