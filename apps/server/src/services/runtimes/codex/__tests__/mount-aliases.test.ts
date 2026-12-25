import { describe, expect, it } from 'vitest';
import { parseMounts, withMountAliases } from '../policy/mount-aliases.js';

/** One `/proc/self/mountinfo` line. */
const line = (id: number, device: string, root: string, point: string) =>
  `${id} 1 ${device} ${root} ${point} rw,relatime shared:${id} - ext4 /dev/made-up rw`;

/** A made-up host: these mounts, and real paths equal to the paths given. */
function seen(lines: string[], links: Record<string, string> = {}) {
  return {
    mountinfo: () => lines.join('\n'),
    realpath: (file: string) => links[file] ?? file,
  };
}

const ROOT = line(1, '8:1', '/', '/');

describe('withMountAliases', () => {
  it('repeats a hidden folder where a bind mount shows its parent', () => {
    const globs = new Set<string>();
    expect(
      withMountAliases(
        { '/home/u/.claude/backups': 'deny', '/home/u/.dork/agent.json': 'read' },
        globs,
        false,
        seen([ROOT, line(2, '8:1', '/home/u', '/mnt/view')])
      )
    ).toEqual({
      '/home/u/.claude/backups': 'deny',
      '/home/u/.dork/agent.json': 'read',
      '/mnt/view/.claude/backups': 'deny',
      '/mnt/view/.dork/agent.json': 'read',
    });
  });

  it('repeats a path held on a mount at the filesystem’s top mounted again', () => {
    // The home is a bind of /srv/homes/u; the whole disk shows again at /disk.
    const mounts = [
      ROOT,
      line(2, '8:2', '/', '/srv'),
      line(3, '8:2', '/homes/u', '/home/u'),
      line(4, '8:2', '/', '/disk'),
    ];
    expect(
      Object.keys(withMountAliases({ '/home/u/.netrc': 'deny' }, new Set(), false, seen(mounts)))
    ).toEqual(['/home/u/.netrc', '/disk/homes/u/.netrc', '/srv/homes/u/.netrc']);
  });

  it('repeats a glob at its base’s other place, as a glob', () => {
    const globs = new Set(['/home/u/project/**/*.pem']);
    const result = withMountAliases(
      { '/home/u/project/**/*.pem': 'deny' },
      globs,
      false,
      seen([ROOT, line(2, '8:1', '/home/u/project', '/work\\040[1]')])
    );
    expect(result['/work [[]1]/**/*.pem']).toBe('deny');
    expect(globs.has('/work [[]1]/**/*.pem')).toBe(true);
  });

  it('gives a mount of part of a protected folder that folder’s rule whole, and a deep glob’s', () => {
    const entries = {
      '/home/u/.dork': 'deny',
      '/home/u/**/*.pem': 'deny',
      '/home/u/.claude.json*': 'deny',
    } as const;
    const globs = new Set(['/home/u/**/*.pem', '/home/u/.claude.json*']);
    const mounts = [
      ROOT,
      line(2, '8:1', '/home/u/.dork/agents/a', '/srv/a'),
      line(3, '8:1', '/home/u/code', '/work'),
      line(4, '8:1', '/home/u/.dork/relay', '/home/u/.dork/relay'),
    ];
    const result = withMountAliases(entries, globs, false, seen(mounts));
    expect(result).toEqual({
      ...entries,
      '/srv/a': 'deny',
      '/srv/a/**/*.pem': 'deny',
      '/work/**/*.pem': 'deny',
    });
    expect([...globs].sort()).toEqual([
      '/home/u/**/*.pem',
      '/home/u/.claude.json*',
      '/srv/a/**/*.pem',
      '/work/**/*.pem',
    ]);
  });

  it('keeps the stricter rule at both places, and leaves other filesystems and missing paths', () => {
    const result = withMountAliases(
      { '/home/u/.netrc': 'read', '/mnt/view/.netrc': 'deny', '/home/u/missing': 'deny' },
      new Set(),
      false,
      {
        ...seen([ROOT, line(2, '8:1', '/home/u', '/mnt/view'), line(3, '9:9', '/', '/other')]),
        realpath: (file) => (file === '/home/u/missing' ? undefined : file),
      }
    );
    expect(result).toEqual({
      '/home/u/.netrc': 'deny',
      '/mnt/view/.netrc': 'deny',
      '/home/u/missing': 'deny',
    });
  });

  it('reads escaped mount points', () => {
    expect(parseMounts(line(3, '8:1', '/', '/home/u/my\\040files'))[0]?.point).toBe(
      '/home/u/my files'
    );
  });
});
