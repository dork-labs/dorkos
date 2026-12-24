import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CodexHiddenPathsUnheldError,
  mountPoints,
  movableHiddenPathFolders,
  type FolderHost,
} from '../policy/full-start-hidden-paths.js';
import { failedSetup } from '../transport/app-server-turn-failures.js';
import {
  stopWritingRecords,
  writeRecordsThrough,
} from '../../../session/turn-port/__tests__/record-capture.js';

/** One `/proc/self/mountinfo` line for a mount at `point`. */
const mountLine = (id: number, point: string) =>
  `${id} 1 0:${id} / ${point} rw,relatime shared:${id} - ext4 /dev/made-up${id} rw`;

/**
 * A made-up host: the paths that exist, links by their targets, mount points,
 * and the folders whose entries this user may rename.
 */
function host(options: {
  exists: string[];
  links?: Record<string, string>;
  mounts?: string[];
  writable: string[];
}): FolderHost {
  const resolve = (file: string): string | undefined => {
    for (const [link, target] of Object.entries(options.links ?? {}))
      if (file === link || file.startsWith(link + '/'))
        return resolve(target + file.slice(link.length));
    return file === '/' || options.exists.includes(file) ? file : undefined;
  };
  return {
    realpath: resolve,
    mountinfo: () =>
      [mountLine(1, '/'), ...(options.mounts ?? []).map((m, i) => mountLine(i + 2, m))].join('\n'),
    isLink: (file) => file in (options.links ?? {}),
    mayRename: (parent) => options.writable.includes(parent),
    mayCreate: (dir) => options.writable.includes(dir),
  };
}

// A person's home: theirs to change, the folders above it not.
const HOME = ['/home', '/home/u'];
const writable = ['/home/u', '/home/u/.dork', '/home/u/.claude', '/home/u/.config', '/data'];

describe('movableHiddenPathFolders', () => {
  it('names each folder above a hidden path that is not held', () => {
    const files = [
      '/home/u/.dork',
      '/home/u/.dork/secrets',
      '/home/u/.config',
      '/home/u/.config/gh',
    ];
    expect(
      movableHiddenPathFolders(
        { '/home/u/.dork/secrets': 'deny', '/home/u/.config/gh/hosts.yml': 'deny' },
        host({
          exists: [...HOME, ...files, '/home/u/.config/gh/hosts.yml'],
          writable: [...writable, '/home/u/.config/gh'],
        })
      )
    ).toEqual(['/home/u/.config', '/home/u/.config/gh', '/home/u/.dork']);
  });

  it('names the base a hidden glob searches from', () => {
    expect(
      movableHiddenPathFolders(
        { '/home/u/account/**/.credentials*': 'deny' },
        host({ exists: [...HOME, '/home/u/account'], writable })
      )
    ).toEqual(['/home/u/account']);
  });

  it('judges the real folders behind a linked folder above a hidden path', () => {
    expect(
      movableHiddenPathFolders(
        { '/home/u/.docker/config.json': 'deny' },
        host({
          exists: [...HOME, '/data', '/data/docker', '/data/docker/config.json'],
          links: { '/home/u/.docker': '/data/docker' },
          writable,
        })
      )
    ).toEqual(['/data/docker', '/home/u/.docker']);
  });

  it('judges a hidden path that is itself a link by its target', () => {
    expect(
      movableHiddenPathFolders(
        { '/home/u/.netrc': 'deny' },
        host({
          exists: [...HOME, '/data', '/data/keep', '/data/keep/netrc'],
          links: { '/home/u/.netrc': '/data/keep/netrc' },
          writable,
        })
      )
    ).toEqual(['/data/keep', '/home/u/.netrc']);
  });

  it('judges a hidden folder that does not exist yet from its nearest existing folder', () => {
    expect(
      movableHiddenPathFolders(
        { '/home/u/.dork/backups/later/x': 'deny' },
        host({ exists: [...HOME, '/home/u/.dork'], writable })
      )
    ).toEqual(['/home/u/.dork']);
  });

  it('refuses a held target behind a link this user could rename', () => {
    expect(
      movableHiddenPathFolders(
        { '/home/u/.docker/config.json': 'deny' },
        host({
          exists: [...HOME, '/srv', '/srv/docker', '/srv/docker/config.json'],
          links: { '/home/u/.docker': '/srv/docker' },
          writable,
        })
      )
    ).toEqual(['/home/u/.docker']);
  });

  it('allows a link inside a held folder', () => {
    expect(
      movableHiddenPathFolders(
        { '/opt/held/link/secret': 'deny' },
        host({
          exists: ['/opt', '/opt/held', '/srv', '/srv/x', '/srv/x/secret'],
          links: { '/opt/held/link': '/srv/x' },
          writable,
        })
      )
    ).toEqual([]);
  });

  it('refuses a missing hidden path where this user could make it, even in a held folder', () => {
    expect(
      movableHiddenPathFolders(
        { '/home/u/.dork/relay': 'deny' },
        host({ exists: [...HOME, '/home/u/.dork'], mounts: ['/home/u/.dork'], writable })
      )
    ).toEqual(['/home/u/.dork']);
  });

  it('allows a missing hidden path where nothing can be made', () => {
    expect(
      movableHiddenPathFolders(
        { '/opt/held/relay': 'deny' },
        host({ exists: ['/opt', '/opt/held'], writable })
      )
    ).toEqual([]);
  });

  it('holds a folder that mountinfo lists as a mount point', () => {
    expect(
      movableHiddenPathFolders(
        { '/home/u/.dork/secrets': 'deny' },
        host({
          exists: [...HOME, '/home/u/.dork', '/home/u/.dork/secrets'],
          mounts: ['/home/u/.dork'],
          writable,
        })
      )
    ).toEqual([]);
  });

  it('does not count a folder mountinfo leaves out, such as a btrfs subvolume', () => {
    // A subvolume has its own device number but no mountinfo line.
    const info = [mountLine(1, '/'), mountLine(2, '/home')].join('\n');
    expect([...mountPoints(info)]).toEqual(['/', '/home']);
    expect(
      movableHiddenPathFolders(
        { '/home/u/.dork/secrets': 'deny' },
        {
          ...host({ exists: [...HOME, '/home/u/.dork', '/home/u/.dork/secrets'], writable }),
          mountinfo: () => info,
        }
      )
    ).toEqual(['/home/u/.dork']);
  });

  it('reads escaped mount points', () => {
    expect([...mountPoints(mountLine(3, '/home/u/my\\040files'))]).toEqual(['/home/u/my files']);
  });

  it('holds a folder the profile mounts, and a folder inside a read-only one', () => {
    expect(
      movableHiddenPathFolders(
        {
          '/home/u/.claude': 'read',
          '/home/u/.claude/backups': 'deny',
          '/home/u/.claude/sub/key': 'deny',
        },
        host({
          exists: [
            ...HOME,
            '/home/u/.claude',
            '/home/u/.claude/backups',
            '/home/u/.claude/sub',
            '/home/u/.claude/sub/key',
          ],
          writable,
        })
      )
    ).toEqual([]);
  });

  it('allows a hidden path at the filesystem root, and one under folders nobody may rename', () => {
    expect(
      movableHiddenPathFolders(
        { '/secret.json': 'deny', '/home/u/.netrc': 'deny' },
        host({ exists: [...HOME, '/secret.json', '/home/u/.netrc'], writable })
      )
    ).toEqual([]);
  });

  it('ignores what is only read-only or written', () => {
    expect(
      movableHiddenPathFolders(
        { ':root': 'write', '/home/u/.dork/agent.json': 'read' },
        host({ exists: [...HOME, '/home/u/.dork', '/home/u/.dork/agent.json'], writable })
      )
    ).toEqual([]);
  });

  describe('on the real filesystem', () => {
    const roots: string[] = [];
    afterEach(() => {
      for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });

    it('names a folder this user owns above a hidden file', () => {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'full-hidden-')));
      roots.push(root);
      fs.mkdirSync(path.join(root, 'data', 'backups'), { recursive: true });
      const found = movableHiddenPathFolders({ [path.join(root, 'data', 'backups')]: 'deny' });
      expect(found).toContain(path.join(root, 'data'));
      expect(found).toContain(root);
    });
  });
});

it('shows the owner the plain reason when a Full start refuses', () => {
  const refused = new CodexHiddenPathsUnheldError(['/home/u/.dork']);
  expect([...failedSetup('s1', refused)]).toEqual([
    {
      type: 'error',
      data: {
        message:
          'Codex can’t keep protected files hidden at Full access here. Choose Ask, then retry.',
        code: 'codex_full_hidden_paths_unheld',
        details: '/home/u/.dork',
      },
    },
    { type: 'done', data: { sessionId: 's1' } },
  ]);
});

it('writes one audit row naming the chat and its agent when a Full start refuses', () => {
  const audit = vi.fn(() => true);
  writeRecordsThrough({ audit });
  try {
    Array.from(
      failedSetup('chat-demo-1', new CodexHiddenPathsUnheldError(['/home/u/.dork']), 'agent-1')
    );
  } finally {
    stopWritingRecords();
  }
  expect(audit).toHaveBeenCalledTimes(1);
  expect(audit).toHaveBeenCalledWith({
    action: 'codex.full_start.refused',
    operation: 'execute',
    target: { type: 'session', id: 'chat-demo-1', containerId: 'agent-1' },
    outcome: 'refused',
    error: 'codex_full_hidden_paths_unheld',
    summary: 'Codex Full start refused on Linux',
  });
});
