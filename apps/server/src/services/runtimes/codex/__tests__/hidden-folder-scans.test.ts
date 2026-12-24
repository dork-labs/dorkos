import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexVendoredRg } from '../policy/deep-glob-rg.js';
import { codexScanRoot, keepScansOutOfHiddenFolders } from '../policy/hidden-folder-scans.js';
import { codexPermissionProfile, codexProtectedConfig } from '../policy/protected-profile.js';
import { completeHostFixture } from '../app-server/__tests__/fixtures/complete-protected-home.js';

// Real throwaway folders: the skip is decided on what is on disk (DOR-3949).
let root: string;
let home: string;
let backups: string;
let backup: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-hidden-scan-')));
  home = path.join(root, 'home');
  backups = path.join(home, '.claude', 'backups');
  backup = path.join(backups, '.claude.json.backup.1794126006599');
  fs.mkdirSync(backups, { recursive: true });
  fs.writeFileSync(backup, '{}');
  fs.writeFileSync(path.join(home, '.claude.json'), '{}');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** A profile with keys outside the hidden folder and two inside it. */
function entries(): Record<string, 'read' | 'deny'> {
  return {
    [`${home}/**/.claude.json*`]: 'deny',
    [`${home}/.claude.json*`]: 'deny',
    [`${home}/.claude/.credentials*`]: 'deny',
    [backups]: 'deny',
    [`${home}/.claude.json`]: 'deny',
    [backup]: 'deny',
    [`${backups}/**/.env`]: 'deny',
  };
}

/** The profile without its two keys inside the hidden folder. */
function dropped(): Record<string, 'read' | 'deny'> {
  const inside = new Set([backup, `${backups}/**/.env`]);
  return Object.fromEntries(Object.entries(entries()).filter(([key]) => !inside.has(key)));
}

describe('keepScansOutOfHiddenFolders', () => {
  it('drops the keys inside a folder hidden whole and keeps every other key', () => {
    expect(keepScansOutOfHiddenFolders(entries(), [], 'linux')).toEqual(dropped());
  });

  it('never writes a key of its own, so no `!` key reaches Codex', () => {
    const result = keepScansOutOfHiddenFolders(entries(), [], 'linux');
    for (const key of Object.keys(result)) expect(entries()).toHaveProperty([key]);
  });

  it('keeps a mask on a file beside the hidden folder, not inside it', () => {
    const beside = path.join(home, '.claude', 'backups-old');
    fs.writeFileSync(beside, '{}');
    const result = keepScansOutOfHiddenFolders({ ...entries(), [beside]: 'deny' }, [], 'linux');
    expect(result[beside]).toBe('deny');
  });

  it('keeps a glob whose scan starts above the hidden folder', () => {
    const above = `${home}/.claude/**/.env`;
    expect(codexScanRoot(above)).toBe(path.join(home, '.claude'));
    const result = keepScansOutOfHiddenFolders({ ...entries(), [above]: 'deny' }, [], 'linux');
    expect(result[above]).toBe('deny');
  });

  it('drops nothing under a write-only folder, which still shows its contents', () => {
    const before = { ...entries(), [backups]: 'read' as const };
    expect(keepScansOutOfHiddenFolders(before, [], 'linux')).toEqual(before);
  });

  it('drops nothing when the hidden folder is a link', () => {
    const target = path.join(root, 'elsewhere');
    fs.renameSync(backups, target);
    fs.symlinkSync(target, backups, 'dir');
    expect(keepScansOutOfHiddenFolders(entries(), [], 'linux')).toEqual(entries());
  });

  it('drops nothing when a folder above it is a link', () => {
    const real = path.join(root, 'real-claude');
    fs.renameSync(path.join(home, '.claude'), real);
    fs.symlinkSync(real, path.join(home, '.claude'), 'dir');
    expect(keepScansOutOfHiddenFolders(entries(), [], 'linux')).toEqual(entries());
  });

  it('drops nothing when the hidden folder holds a link to a file elsewhere', () => {
    const secret = path.join(root, 'secret.json');
    fs.writeFileSync(secret, '{}');
    fs.symlinkSync(secret, path.join(backups, '.claude.json.backup.link'));
    expect(keepScansOutOfHiddenFolders(entries(), [], 'linux')).toEqual(entries());
  });

  it('drops nothing when a link sits deeper inside the hidden folder', () => {
    fs.mkdirSync(path.join(backups, 'deeper'));
    fs.symlinkSync(root, path.join(backups, 'deeper', 'out'), 'dir');
    expect(keepScansOutOfHiddenFolders(entries(), [], 'linux')).toEqual(entries());
  });

  it('drops nothing when the folder is too large to check', () => {
    for (let index = 0; index < 4097; index++)
      fs.writeFileSync(path.join(backups, `.claude.json.backup.${index}`), '');
    expect(keepScansOutOfHiddenFolders(entries(), [], 'linux')).toEqual(entries());
  });

  it('drops nothing for a folder whose path has glob characters', () => {
    const odd = path.join(home, 'we[ir]d');
    fs.mkdirSync(odd);
    const inside = path.join(odd, 'x');
    const before = { [odd]: 'deny' as const, [inside]: 'deny' as const };
    expect(keepScansOutOfHiddenFolders(before, [], 'linux')).toEqual(before);
  });

  it('drops nothing for a missing folder', () => {
    fs.rmSync(backups, { recursive: true });
    expect(keepScansOutOfHiddenFolders(entries(), [], 'linux')).toEqual(entries());
  });

  it('keeps only the outermost of nested hidden folders', () => {
    const inner = path.join(backups, 'inner');
    fs.mkdirSync(inner);
    const result = keepScansOutOfHiddenFolders({ ...entries(), [inner]: 'deny' }, [], 'linux');
    expect(result).toEqual(dropped());
  });

  it('drops nothing when Codex opens a folder back up inside the hidden one', () => {
    const work = path.join(backups, 'work');
    fs.mkdirSync(work);
    for (const opened of [work, backups])
      expect(keepScansOutOfHiddenFolders(entries(), [opened], 'linux')).toEqual(entries());
  });

  it('still drops the keys inside when the opened folder sits beside the hidden one', () => {
    const project = path.join(home, 'project');
    expect(keepScansOutOfHiddenFolders(entries(), [project], 'linux')).toEqual(dropped());
  });

  it.each(['darwin', 'win32'] as const)(
    'changes nothing on %s, which masks no scan',
    (platform) => {
      expect(keepScansOutOfHiddenFolders(entries(), [], platform)).toEqual(entries());
    }
  );
});

describe('the rendered Linux profile', () => {
  /** Render the Linux profile for a made-up home, account and project. */
  async function renderLinux(permissionMode: string, account: string) {
    // Find this host's `rg` first: the Linux one is looked for once Linux is faked.
    codexVendoredRg();
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      const policy = {
        roots: {
          cwd: path.join(root, 'project'),
          data: path.join(root, 'data'),
          home,
          accounts: [account],
          agentFolders: [path.join(root, 'project')],
          agentHomes: [path.join(root, 'project')],
        },
        writable: [path.join(root, 'project')],
      };
      completeHostFixture(policy, [home, policy.roots.data, policy.roots.cwd, account]);
      const config = await codexProtectedConfig(policy.roots.cwd, policy, { permissionMode });
      const profiles = config.permissions as Record<string, { filesystem: Record<string, string> }>;
      return profiles[codexPermissionProfile({ permissionMode })]!.filesystem;
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  }

  it.each(['default', 'acceptEdits', 'bypassPermissions'])(
    'keeps the backups masks and every .claude.json* rule at %s',
    async (permissionMode) => {
      const account = path.join(root, 'claude-work');
      const files = await renderLinux(permissionMode, account);
      expect(files[backups]).toBe('deny');
      expect(files[path.join(account, 'backups')]).toBe('deny');
      expect(files[`${home}/**/.claude.json*`]).toBe('deny');
      expect(files[`${home}/.claude.json*`]).toBe('deny');
      expect(files[`${account}/.claude.json*`]).toBe('deny');
      // Codex 0.168+ reads a leading `!` literally; no key may lean on it.
      expect(Object.keys(files).filter((key) => key.includes('/!'))).toEqual([]);
    }
  );

  // `:workspace` opens the temp folder for writes; one inside a hidden folder
  // brings that folder's contents back, so its keys are never dropped.
  it('keeps the keys inside a hidden folder that holds the temp folder', async () => {
    const account = path.join(root, 'claude-work');
    const tmp = path.join(account, 'backups', 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    vi.stubEnv('TMPDIR', tmp);
    try {
      expect(os.tmpdir()).toBe(tmp);
      const before = {
        [path.join(account, 'backups')]: 'deny' as const,
        [path.join(account, 'backups', 'x')]: 'deny' as const,
      };
      const opened = [...new Set(['/tmp', os.tmpdir()])];
      expect(keepScansOutOfHiddenFolders(before, opened, 'linux')).toEqual(before);
      const files = await renderLinux('acceptEdits', account);
      expect(files[path.join(account, 'backups')]).toBe('deny');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
