import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CodexHiddenPathsUnheldError,
  unheldProtectedPaths,
  type FolderHost,
} from '../policy/full-start-hidden-paths.js';
import { failedSetup } from '../transport/app-server-turn-failures.js';
import {
  stopWritingRecords,
  writeRecordsThrough,
} from '../../../session/turn-port/__tests__/record-capture.js';

/** A made-up host with these links. */
const host = (links: string[] = []): FolderHost => ({ isLink: (file) => links.includes(file) });

describe('unheldProtectedPaths', () => {
  it('holds every exact, missing and glob path with no link on the way', () => {
    expect(
      unheldProtectedPaths(
        {
          ':root': 'write',
          '/.git': 'write',
          '/home/u/.claude/backups': 'deny',
          '/home/u/.dork/relay': 'deny',
          '/home/u/.dork/agent.json': 'read',
          '/home/u/project/**/*.pem': 'deny',
          '/home/u/site [old]/key': { '.': 'deny' },
        },
        host()
      )
    ).toEqual([]);
  });

  it('names each link on the way to a hidden or read-only path as written', () => {
    expect(
      unheldProtectedPaths(
        {
          '/home/u/.docker/config.json': 'deny',
          '/home/u/.netrc': 'deny',
          '/home/u/.config/tool/settings.json': 'read',
        },
        host(['/home/u/.docker', '/home/u/.netrc', '/home/u/.config'])
      )
    ).toEqual(['/home/u/.config', '/home/u/.docker', '/home/u/.netrc']);
  });

  it('names each link on the way to a hidden glob’s base, the base included', () => {
    expect(
      unheldProtectedPaths(
        { '/srv/data/agents/**/.env': 'deny' },
        host(['/srv', '/srv/data/agents'])
      )
    ).toEqual(['/srv', '/srv/data/agents']);
  });

  it('ignores a link below a glob’s base and anything only written', () => {
    expect(
      unheldProtectedPaths(
        { '/home/u/project/**/*.pem': 'deny', '/home/u/.codex': 'write' },
        host(['/home/u/project/vendor', '/home/u/.codex'])
      )
    ).toEqual([]);
  });

  it('names a key that is not an absolute path', () => {
    expect(unheldProtectedPaths({ '.dork/relay': 'deny', 'secrets/**': 'deny' }, host())).toEqual([
      '.dork/relay',
      'secrets/**',
    ]);
  });

  describe('on the real filesystem', () => {
    const roots: string[] = [];
    afterEach(() => {
      for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });

    it('names a linked folder above a hidden file, and holds the real one', () => {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'full-hidden-')));
      roots.push(root);
      fs.mkdirSync(path.join(root, 'real', 'keys'), { recursive: true });
      fs.symlinkSync(path.join(root, 'real'), path.join(root, 'linked'));
      expect(
        unheldProtectedPaths({
          [path.join(root, 'linked', 'keys')]: 'deny',
          [path.join(root, 'real', 'keys')]: 'deny',
        })
      ).toEqual([path.join(root, 'linked')]);
    });
  });
});

it.each([
  {
    atFull: true,
    code: 'codex_full_hidden_paths_unheld',
    message: 'Codex can’t keep protected files hidden at Full access here. Choose Ask, then retry.',
  },
  {
    atFull: false,
    code: 'codex_hidden_paths_unheld',
    message: 'Codex can’t keep protected files hidden here. Choose Ask, then retry.',
  },
])('shows the owner the plain reason when a start refuses (Full: $atFull)', (row) => {
  const refused = new CodexHiddenPathsUnheldError(['/home/u/.docker'], row.atFull);
  expect([...failedSetup('s1', refused)]).toEqual([
    {
      type: 'error',
      data: { message: row.message, code: row.code, details: '/home/u/.docker' },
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
