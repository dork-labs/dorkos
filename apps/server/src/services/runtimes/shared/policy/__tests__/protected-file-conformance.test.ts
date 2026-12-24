/** The same protected paths reach each native file approval seam. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PERSON_ONLY_DATA_PATHS,
  PROTECTED_PATHS,
} from '../../../../core/protected-paths/protected-paths.js';
import {
  isProtectedPath,
  searchTouchesProtectedPath,
  type ProtectedPathRoots,
} from '../../../../core/protected-paths/protected-path-check.js';
import { protectedFileVerdict } from '../../../opencode/messaging/protected-files.js';
import { DoeApprovals } from '../../../doe/approvals.js';

type FileApproval = ReturnType<DoeApprovals['callback']>;

let root: string;
let roots: ProtectedPathRoots;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'protected-file-conformance-'));
  roots = {
    cwd: path.join(root, 'desk'),
    data: path.join(root, 'data'),
    home: path.join(root, 'home'),
    accounts: [path.join(root, 'account')],
    agentFolders: [path.join(root, 'desk')],
    agentHomes: [path.join(root, 'agent')],
  };
  for (const folder of [roots.cwd, roots.data, roots.home, ...roots.accounts, ...roots.agentHomes])
    mkdirSync(folder, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const adapters = ['shared', 'opencode', 'doe'] as const;
/** Whether `adapter` refuses `operation` on `file`, at Full or below it. */
async function refused(
  adapter: (typeof adapters)[number],
  file: string,
  operation: 'read' | 'write',
  full = false
) {
  const atLevel = { ...roots, full };
  if (adapter === 'shared') return isProtectedPath(file, operation, atLevel);
  if (adapter === 'opencode')
    return (
      protectedFileVerdict(
        {
          toolName: operation === 'write' ? 'edit' : 'read',
          input: JSON.stringify({ filepath: file }),
        },
        atLevel
      ) === 'deny'
    );
  const signal = new AbortController().signal;
  const tool: Parameters<FileApproval>[0] = {
    name: operation,
    description: 'Probe',
    schema: {},
    execute: async () => ({ content: [] }),
  };
  const context: Parameters<FileApproval>[2] = {
    sessionId: 'probe',
    scope: 'main',
    workingDirectory: roots.cwd,
    signal,
    emit: () => {},
  };
  return (
    // Doe reads the level from its mode, never from the roots: Accept edits is below Full and
    // still answers an unprotected write without a card.
    (await new DoeApprovals().callback(
      full ? 'bypassPermissions' : 'acceptEdits',
      () => {},
      signal,
      false,
      new Set(),
      roots
    )(tool, { path: file }, context)) === 'deny'
  );
}

describe.each(adapters)('%s native file protection', (adapter) => {
  it.each(PROTECTED_PATHS)('refuses $deny at $root/$path', async (entry) => {
    const base =
      entry.root === 'data'
        ? roots.data
        : entry.root === 'home'
          ? roots.home
          : entry.root === 'account'
            ? roots.accounts[0]!
            : entry.root === 'agent-home'
              ? roots.agentHomes[0]!
              : roots.cwd;
    const file = path.join(
      base,
      ...(entry.root === 'anywhere' || entry.root === 'agent-folder' ? ['nested'] : []),
      entry.path.replaceAll('*', 'sample')
    );
    expect(await refused(adapter, file, entry.deny)).toBe(true);
  });

  // DOR-5241: DorkOS's key and secret files in the data folder, named as their
  // writers name them, temp files included. Refused at every level, Full too.
  it.each([
    'hub-signing-key.pem',
    'hub-signing-key.pem.4242.tmp',
    'session-relay/pin.json',
    'session-relay/computer-key.pem',
    'session-relay/.computer-key.pem.4242.made-up-uuid.tmp',
    'setup-code',
    'step-up/page-stamp.key',
    'step-up/page-stamp.key.4242.tmp',
    'better-auth-secret.4242.tmp',
  ])('refuses a read of %s below Full and at Full', async (file) => {
    const target = path.join(roots.data, file);
    expect(await refused(adapter, target, 'read')).toBe(true);
    expect(await refused(adapter, target, 'read', true)).toBe(true);
  });

  // G2 (W10): the signed rules copies an agent computer holds, its relay keys
  // and the home's signing key. No agent reads or writes them, Full included.
  it.each([
    'agent-computer/rules/01KJXYKJYW4N8QGQ5W4GB6YR01.json',
    'agent-computer/rules/.01KJXYKJYW4N8QGQ5W4GB6YR01.json.4242.tmp',
    'agent-computer/rules',
    'session-relay/approval-keys.json',
    'hub-signing-key.pem',
    'hub-signing-key.pem.4242.tmp',
  ])('refuses reading and writing %s at every level', async (file) => {
    const target = path.join(roots.data, file);
    for (const full of [false, true]) {
      expect(await refused(adapter, target, 'read', full)).toBe(true);
      expect(await refused(adapter, target, 'write', full)).toBe(true);
    }
  });

  // The home's signing key, the page-stamp key, the chat connections, the MCP
  // servers every agent starts with, and their temp files: only the server
  // writes them.
  it.each([
    'hub-signing-key.pem',
    'hub-signing-key.pem.4242.tmp',
    'step-up/page-stamp.key',
    'step-up/page-stamp.key.4242.tmp',
    'relay/adapters.json',
    'relay/.adapters.json.4242.tmp',
    'mcp/global-servers.json',
    'mcp/.global-servers.json.4242.tmp',
    'better-auth-secret.4242.tmp',
  ])('refuses a write of %s below Full and at Full', async (file) => {
    const target = path.join(roots.data, file);
    expect(await refused(adapter, target, 'write')).toBe(true);
    expect(await refused(adapter, target, 'write', true)).toBe(true);
  });

  // Which agent answers each chat app conversation, the session each agent's relay messages
  // resume, and their temp files (`writeFileAtomic`'s `.<name>.<pid>.<uuid>.tmp`): only the
  // server writes them.
  it.each([
    'relay/bindings.json',
    'relay/.bindings.json.4242.0a1b.tmp',
    'relay/agent-sessions.json',
    'relay/.agent-sessions.json.4242.made-up-uuid.tmp',
  ])('refuses a write of %s below Full and at Full', async (file) => {
    const target = path.join(roots.data, file);
    expect(await refused(adapter, target, 'write')).toBe(true);
    expect(await refused(adapter, target, 'write', true)).toBe(true);
  });

  // The relay's access rules and their temp file (`<name>.<pid>.<uuid>.tmp`, beside them), in the
  // data folder and its default copy: only the server reads or writes them.
  it.each([
    'relay/access-rules.json',
    'relay/access-rules.json.4242.made-up-uuid.tmp',
    '.dork/relay/access-rules.json',
  ])('refuses reading and writing %s below Full and at Full', async (file) => {
    const base = file.startsWith('.dork/') ? roots.home : roots.data;
    const target = path.join(base, file);
    for (const operation of ['read', 'write'] as const) {
      expect(await refused(adapter, target, operation)).toBe(true);
      expect(await refused(adapter, target, operation, true)).toBe(true);
    }
  });

  // A relay message, named as the mailbox store writes one (`tmp/`, then `new/`), in the data
  // folder and its default copy: only the server writes them.
  it.each([
    'relay/mailboxes/relay.agent.made-up/new/01JZZZZZZZZZZZZZZZZZZZZZZZ.json',
    'relay/mailboxes/relay.agent.made-up/tmp/01JZZZZZZZZZZZZZZZZZZZZZZZ.json',
    '.dork/relay/mailboxes/relay.agent.made-up/new/01JZZZZZZZZZZZZZZZZZZZZZZZ.json',
  ])('refuses a write of %s below Full and at Full', async (file) => {
    const target = path.join(file.startsWith('.dork/') ? roots.home : roots.data, file);
    expect(await refused(adapter, target, 'write')).toBe(true);
    expect(await refused(adapter, target, 'write', true)).toBe(true);
  });

  // The default data folder's copy of each data entry, for a launch whose data folder is somewhere
  // else: derived from the data list, so a missing copy fails here. A folder's copy is probed
  // with a file inside it, the way a write lands.
  const homeCopy = (entry: (typeof PERSON_ONLY_DATA_PATHS)[number]) =>
    path.join(
      roots.home,
      '.dork',
      entry.path.replaceAll('*', 'sample'),
      ...(entry.kind === 'folder' ? ['made-up-child'] : [])
    );
  it.each(PERSON_ONLY_DATA_PATHS.filter((entry) => !entry.belowFull))(
    'refuses a write of ~/.dork/$path below Full and at Full',
    async (entry) => {
      expect(await refused(adapter, homeCopy(entry), 'write')).toBe(true);
      expect(await refused(adapter, homeCopy(entry), 'write', true)).toBe(true);
    }
  );

  // The browser sign-in stores' copies are refused below Full only, as their data entries are.
  it.each(PERSON_ONLY_DATA_PATHS.filter((entry) => entry.belowFull))(
    'refuses a write of ~/.dork/$path below Full, and lets Full write it',
    async (entry) => {
      expect(await refused(adapter, homeCopy(entry), 'write')).toBe(true);
      expect(isProtectedPath(homeCopy(entry), 'write', { ...roots, full: true })).toBe(false);
    }
  );

  // The same copies, named as their writers name them.
  it.each([
    '.dork/permissions/person-set-agent-permissions.json',
    '.dork/dorkos.db-wal',
    '.dork/config.json.bak',
    '.dork/relay/agent-sessions.json',
    '.dork/relay/.agent-sessions.json.4242.made-up-uuid.tmp',
  ])('refuses a write of ~/%s at Full', async (file) => {
    expect(await refused(adapter, path.join(roots.home, file), 'write', true)).toBe(true);
  });

  // DOR-3613: an agent that reads the person's DorkOS sign-in, or the agent
  // browser's cookies, can act as the person (and press Resume on a paused
  // browser). Each of these is a real file those stores keep.
  it.each([
    [
      'the desktop app’s cookie store (macOS)',
      'home',
      'Library/Application Support/DorkOS/Cookies',
    ],
    ['its newer cookie store', 'home', 'Library/Application Support/DorkOS/Network/Cookies'],
    [
      'its page storage, where the person proof lives',
      'home',
      'Library/Application Support/DorkOS/Local Storage/leveldb/000003.log',
    ],
    [
      'its built-in browser’s sign-ins',
      'home',
      'Library/Application Support/DorkOS/Partitions/dorkos-local-browser/Cookies',
    ],
    ['the desktop app’s cookie store (Windows)', 'home', 'AppData/Roaming/DorkOS/Network/Cookies'],
    ['the desktop app’s cookie store (Linux)', 'home', '.config/DorkOS/Cookies'],
    [
      'a development build’s cookie store',
      'home',
      'Library/Application Support/@dorkos/desktop/Network/Cookies',
    ],
    // macOS folders are case-insensitive: the same file under other letters.
    ['the cookie store spelt in other case', 'home', 'library/application support/dorkos/Cookies'],
    ['its page storage in capitals', 'home', 'LIBRARY/APPLICATION SUPPORT/DORKOS/Local Storage/x'],
    ['the agent browser’s saved sign-in', 'data', 'browser/storage-state.json'],
    ['the agent browser’s own cookies', 'data', 'browser/profile/Default/Cookies'],
    ['a named profile’s cookies', 'data', 'browser-profiles/made-up-profile/Default/Cookies'],
    ['the local browser’s saved logins', 'data', 'local-browser/saved-logins/Default/Cookies'],
    ['the default data folder’s agent browser', 'home', '.dork/browser/profile/Default/Cookies'],
  ] as const)('refuses reading %s', async (_what, root, file) => {
    const base = root === 'home' ? roots.home : roots.data;
    expect(await refused(adapter, path.join(base, file), 'read')).toBe(true);
  });

  it('follows a link to the desktop app’s folder, and a link to its cookie file', async () => {
    const appData = path.join(roots.home, 'Library', 'Application Support', 'DorkOS');
    mkdirSync(path.join(appData, 'Network'), { recursive: true });
    writeFileSync(path.join(appData, 'Network', 'Cookies'), 'made-up');
    symlinkSync(appData, path.join(roots.cwd, 'app-data'));
    symlinkSync(path.join(appData, 'Network', 'Cookies'), path.join(roots.cwd, 'jar.db'));
    expect(
      await refused(adapter, path.join(roots.cwd, 'app-data', 'Network', 'Cookies'), 'read')
    ).toBe(true);
    expect(await refused(adapter, path.join(roots.cwd, 'jar.db'), 'read')).toBe(true);
  });

  it('follows a link to an agent browser profile', async () => {
    const profile = path.join(roots.data, 'browser-profiles', 'made-up-profile');
    mkdirSync(path.join(profile, 'Default'), { recursive: true });
    writeFileSync(path.join(profile, 'Default', 'Cookies'), 'made-up');
    symlinkSync(profile, path.join(roots.cwd, 'profile-link'));
    expect(
      await refused(adapter, path.join(roots.cwd, 'profile-link', 'Default', 'Cookies'), 'read')
    ).toBe(true);
  });

  // DOR-4136: an agent that writes a browser sign-in store can start every later
  // agent browser signed in to an account it chose, or wipe the person's own.
  it.each([
    ['the saved session every agent browser starts from', 'data', 'browser/storage-state.json'],
    ['the saved session’s temp file', 'data', 'browser/.storage-state.json.123.made-up.tmp'],
    ['the login profile’s cookies', 'data', 'browser/profile/Default/Cookies'],
    ['a named profile’s cookies', 'data', 'browser-profiles/made-up-profile/Default/Cookies'],
    ['the local browser’s saved logins', 'data', 'local-browser/saved-logins/Default/Cookies'],
    [
      'the desktop app’s cookie store',
      'home',
      'Library/Application Support/DorkOS/Network/Cookies',
    ],
    ['its page storage', 'home', 'Library/Application Support/DorkOS/Local Storage/leveldb/1.log'],
    ['its built-in browser', 'home', 'Library/Application Support/DorkOS/Partitions/x/Cookies'],
    ['a development build’s cookie store', 'home', '.config/@dorkos/desktop/Cookies'],
    ['the cookie store in other case', 'home', 'library/application support/dorkos/cookies'],
    ['the default data folder’s saved session', 'home', '.dork/browser/storage-state.json'],
    // The config every agent browser starts with, which keeps it off DorkOS Cloud.
    ['the agent browser’s guard config', 'data', 'browser/agent-browser-guard.json'],
    ['its temp file', 'data', 'browser/agent-browser-guard.json.123.456.tmp'],
    ['the default data folder’s guard config', 'home', '.dork/browser/agent-browser-guard.json'],
  ] as const)('refuses writing %s', async (_what, root, file) => {
    const base = root === 'home' ? roots.home : roots.data;
    expect(await refused(adapter, path.join(base, file), 'write')).toBe(true);
  });

  it('refuses a write through a link to the saved session or a profile', async () => {
    const browser = path.join(roots.data, 'browser');
    mkdirSync(path.join(browser, 'profile', 'Default'), { recursive: true });
    writeFileSync(path.join(browser, 'storage-state.json'), '{}');
    symlinkSync(path.join(browser, 'storage-state.json'), path.join(roots.cwd, 'state.json'));
    symlinkSync(path.join(browser, 'profile'), path.join(roots.cwd, 'profile'));
    expect(await refused(adapter, path.join(roots.cwd, 'state.json'), 'write')).toBe(true);
    expect(
      await refused(adapter, path.join(roots.cwd, 'profile', 'Default', 'Cookies'), 'write')
    ).toBe(true);
  });

  // The PM and Security's ruling: a Full agent may save a sign-in, as a person
  // can (the full-level refusal is DOR-4102's). Never the guard config. These
  // stores are read secrets too (DOR-3613), and OpenCode's edit tool reads the
  // file it writes, so OpenCode still refuses them for that reason alone.
  it.each([
    ['the saved session', 'data', 'browser/storage-state.json'],
    ['its temp file', 'data', 'browser/.storage-state.json.123.made-up.tmp'],
    ['the login profile’s cookies', 'data', 'browser/profile/Default/Cookies'],
    [
      'the desktop app’s cookie store',
      'home',
      'Library/Application Support/DorkOS/Network/Cookies',
    ],
    ['a development build’s cookie store', 'home', '.config/@dorkos/desktop/Cookies'],
    ['the default data folder’s saved session', 'home', '.dork/browser/storage-state.json'],
    ['the default data folder’s profiles', 'home', '.dork/browser-profiles/p/Default/Cookies'],
  ] as const)('lets a Full agent write %s', async (_what, root, file) => {
    const target = path.join(root === 'home' ? roots.home : roots.data, file);
    expect(isProtectedPath(target, 'write', { ...roots, full: true })).toBe(false);
    expect(await refused(adapter, target, 'write', true)).toBe(
      adapter === 'opencode' && isProtectedPath(target, 'read', roots)
    );
  });

  it.each([
    ['the agent browser’s guard config', 'data', 'browser/agent-browser-guard.json'],
    ['its temp file', 'data', 'browser/agent-browser-guard.json.123.456.tmp'],
    ['the default data folder’s guard config', 'home', '.dork/browser/agent-browser-guard.json'],
    ['the key profile bindings are signed with', 'data', 'browser-profiles/.binding-key'],
    ['the default data folder’s binding key', 'home', '.dork/browser-profiles/.binding-key'],
    // DOR-3105: rewriting it runs the agent's code as the person next time they type `dorkos`.
    ['the Terminal command the person runs', 'home', '.local/bin/dorkos'],
  ] as const)('still refuses a Full agent writing %s', async (_what, root, file) => {
    const target = path.join(root === 'home' ? roots.home : roots.data, file);
    expect(await refused(adapter, target, 'write', true)).toBe(true);
  });

  // On a default install the data folder is `~/.dork`, so its own entries decide, not only the
  // home spellings: a Full agent may write a profile's sign-ins there too.
  describe('with the data folder at its default, ~/.dork', () => {
    beforeEach(() => {
      roots = { ...roots, data: path.join(roots.home, '.dork') };
      mkdirSync(roots.data, { recursive: true });
    });

    it.each([
      ['a named profile’s cookies', 'browser-profiles/made-up-profile/Default/Cookies'],
      ['the local browser’s saved logins', 'local-browser/saved-logins/Default/Cookies'],
      ['the saved session', 'browser/storage-state.json'],
    ])('lets a Full agent write %s, and refuses one below Full', async (_what, file) => {
      const target = path.join(roots.data, file);
      expect(isProtectedPath(target, 'write', { ...roots, full: true })).toBe(false);
      expect(await refused(adapter, target, 'write', true)).toBe(
        adapter === 'opencode' && isProtectedPath(target, 'read', roots)
      );
      expect(await refused(adapter, target, 'write')).toBe(true);
    });

    it('still refuses a Full agent the binding key and the guard config', async () => {
      for (const file of ['browser-profiles/.binding-key', 'browser/agent-browser-guard.json'])
        expect(await refused(adapter, path.join(roots.data, file), 'write', true)).toBe(true);
    });
  });

  it.each(
    PROTECTED_PATHS.filter(
      (entry) => !entry.belowFull && (entry.root === 'data' || entry.root === 'home')
    )
  )('still refuses $deny at $root/$path at Full', async (entry) => {
    const base = entry.root === 'data' ? roots.data : roots.home;
    const file = path.join(base, entry.path.replaceAll('*', 'sample'));
    expect(await refused(adapter, file, entry.deny, true)).toBe(true);
  });

  it('still lets an agent write its own files beside the browser folders', async () => {
    expect(await refused(adapter, path.join(roots.cwd, 'storage-state.json'), 'write')).toBe(false);
    expect(await refused(adapter, path.join(roots.data, 'browser-notes.txt'), 'write')).toBe(false);
  });

  it('still reads ordinary files beside the desktop app’s folder', async () => {
    const other = path.join(roots.home, 'Library/Application Support/Other App/Cookies');
    expect(await refused(adapter, other, 'read')).toBe(false);
  });

  it('keeps normal files and templates accessible', async () => {
    for (const file of ['notes.txt', '.env.example', 'id_rsa.pub', 'credentials/guide.md']) {
      expect(await refused(adapter, path.join(roots.cwd, file), 'read')).toBe(false);
      expect(await refused(adapter, path.join(roots.cwd, file), 'write')).toBe(false);
    }
  });

  it('follows a harmless-looking alias into a secret', async () => {
    const secret = path.join(roots.data, 'host.key');
    writeFileSync(secret, 'made-up');
    const alias = path.join(roots.cwd, 'notes.txt');
    symlinkSync(secret, alias);
    expect(await refused(adapter, alias, 'read')).toBe(true);
  });

  // `*.key` refuses this name wherever it lands; the next case is the one that pins link order.
  it('resolves a link before a parent segment', async () => {
    mkdirSync(path.join(roots.data, 'child'));
    symlinkSync(path.join(roots.data, 'child'), path.join(roots.cwd, 'link'));
    const raw = `${roots.cwd}/link/../host.key`;
    expect(await refused(adapter, raw, 'read')).toBe(true);
  });

  // Read as text, `link/..` is the working folder; read as the disk does, it lands in the
  // protected folder. Only the second matches what the write tool will touch.
  it('refuses a write that reaches a person-only folder only once its link is followed', async () => {
    mkdirSync(path.join(roots.data, 'permissions', 'inner'), { recursive: true });
    symlinkSync(path.join(roots.data, 'permissions', 'inner'), path.join(roots.cwd, 'setup'));
    expect(await refused(adapter, path.join(roots.cwd, 'new.json'), 'write')).toBe(false);
    expect(await refused(adapter, `${roots.cwd}/setup/../new.json`, 'write')).toBe(true);
    expect(await refused(adapter, 'setup/../new.json', 'write')).toBe(true);
  });

  it('refuses a new file through an alias of a person-only folder', async () => {
    mkdirSync(path.join(roots.data, 'permissions'));
    symlinkSync(path.join(roots.data, 'permissions'), path.join(roots.cwd, 'setup'));
    expect(await refused(adapter, path.join(roots.cwd, 'setup', 'new.json'), 'write')).toBe(true);
  });

  it('refuses a future agent home before registry refresh', async () => {
    expect(
      await refused(adapter, path.join(roots.data, 'agents', 'new', '.dork', 'agent.json'), 'write')
    ).toBe(true);
  });
});

it('refuses every file in an OpenCode multi-file edit, including rename targets', () => {
  expect(
    protectedFileVerdict(
      {
        toolName: 'edit',
        input: JSON.stringify({
          files: [
            { filePath: path.join(roots.cwd, 'notes.txt') },
            {
              filePath: path.join(roots.cwd, 'moved.txt'),
              movePath: path.join(roots.data, 'config.json'),
            },
          ],
        }),
      },
      roots
    )
  ).toBe('deny');
});

it('refuses an OpenCode file ask with no usable path', () => {
  for (const input of ['bad json', '{}', 'null', '{"patterns":["*"]}'])
    expect(protectedFileVerdict({ toolName: 'edit', input }, roots)).toBe('deny');
});

it('refuses an OpenCode edit that could read a secret into its diff', () => {
  expect(
    protectedFileVerdict(
      {
        toolName: 'edit',
        input: JSON.stringify({ filepath: path.join(roots.cwd, 'fixture.key') }),
      },
      roots
    )
  ).toBe('deny');
});

it('allows searches of clean roots and refuses only trees containing protected files', () => {
  const clean = path.join(roots.cwd, 'clean');
  mkdirSync(clean);
  writeFileSync(path.join(clean, 'notes.txt'), 'ordinary text');
  expect(searchTouchesProtectedPath(clean, roots)).toBe(false);
  for (const toolName of ['grep', 'glob']) {
    expect(
      protectedFileVerdict({ toolName, input: JSON.stringify({ dorkosSearchRoot: clean }) }, roots)
    ).toBe('allow');
    writeFileSync(path.join(clean, 'fixture.key'), 'made-up');
    expect(
      protectedFileVerdict({ toolName, input: JSON.stringify({ dorkosSearchRoot: clean }) }, roots)
    ).toBe('deny');
    rmSync(path.join(clean, 'fixture.key'));
  }
});

it.each(['grep', 'glob'])('keeps OpenCode native read rules on %s search roots', (toolName) => {
  const search = (dorkosSearchRoot: string) =>
    protectedFileVerdict({ toolName, input: JSON.stringify({ dorkosSearchRoot }) }, roots);
  mkdirSync(path.join(roots.cwd, 'src'));
  writeFileSync(path.join(roots.cwd, 'src', '.env.example'), '');
  writeFileSync(path.join(roots.cwd, 'notes.txt'), '');
  for (const name of ['prod.env', '.env.ci']) {
    const file = path.join(roots.cwd, name);
    writeFileSync(file, '');
    expect(search('.')).toBe('deny');
    expect(search('notes.txt')).toBe('allow');
    expect(search('src')).toBe('allow');
    rmSync(file);
  }
});

it('checks aliased descendants before allowing a folder search', () => {
  const clean = path.join(roots.cwd, 'clean');
  mkdirSync(clean);
  writeFileSync(path.join(roots.data, 'host.key'), 'made-up');
  symlinkSync(path.join(roots.data, 'host.key'), path.join(clean, 'notes.txt'));
  expect(searchTouchesProtectedPath(clean, roots)).toBe(true);
});

it('keeps a protected name refused when its link points to an ordinary file', () => {
  const clean = path.join(roots.cwd, 'clean');
  mkdirSync(clean);
  const ordinary = path.join(roots.cwd, 'ordinary.txt');
  writeFileSync(ordinary, 'ordinary text');
  symlinkSync(ordinary, path.join(clean, 'fixture.key'));
  expect(searchTouchesProtectedPath(clean, roots)).toBe(true);
});
