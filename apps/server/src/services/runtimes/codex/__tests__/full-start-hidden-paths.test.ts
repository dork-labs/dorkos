import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CodexHiddenPathsUnheldError,
  FULL_HIDDEN_PATHS_COPY,
  unheldProtectedPaths,
  type FolderHost,
} from '../policy/full-start-hidden-paths.js';
import { CodexRpcError } from '../app-server/protocol/errors.js';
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

/** A made-up turn at a level, for its agent: only what a failed start reads. */
const turnAt = (permissionMode: 'bypassPermissions' | 'acceptEdits') =>
  ({
    sessionId: 'chat-demo-1',
    settings: { permissionMode },
    tools: { referenceEnv: { DORKOS_AGENT_ID: 'agent-1' } },
  }) as unknown as NonNullable<Parameters<typeof failedSetup>[2]>;

/** The audit rows `failedSetup` writes for one failure. */
function auditRowsOf(...args: Parameters<typeof failedSetup>) {
  const audit = vi.fn((_row: unknown) => true);
  writeRecordsThrough({ audit });
  try {
    return { events: Array.from(failedSetup(...args)), rows: audit.mock.calls.map(([row]) => row) };
  } finally {
    stopWritingRecords();
  }
}

it.each([
  {
    atFull: true,
    error: 'codex_full_hidden_paths_unheld',
    summary: 'Codex Full start refused on Linux',
  },
  { atFull: false, error: 'codex_hidden_paths_unheld', summary: 'Codex start refused on Linux' },
])('writes one audit row naming the chat, its agent and its level (Full: $atFull)', (row) => {
  const refused = new CodexHiddenPathsUnheldError(['/home/u/.dork'], row.atFull);
  const { rows } = auditRowsOf('chat-demo-1', refused, turnAt('bypassPermissions'));
  expect(rows).toEqual([
    {
      action: 'codex.full_start.refused',
      operation: 'execute',
      target: { type: 'session', id: 'chat-demo-1', containerId: 'agent-1' },
      outcome: 'refused',
      error: row.error,
      summary: row.summary,
    },
  ]);
});

describe('Codex’s own start error for a path it can’t hold', () => {
  const rpc = (message: string) => new CodexRpcError('thread/start', { code: -32600, message });
  const link = rpc('error creating thread: deny path crosses writable symlink /home/u/link');
  const helper = rpc(
    'error building bubblewrap command: failed to enumerate unreadable glob paths under /home/u/shut: Permission denied (os error 13)'
  );

  it.each([
    { kind: 'a link on the way', err: link, detail: '/home/u/link' },
    { kind: 'a helper it could not build', err: helper, detail: '/home/u/shut' },
  ])('is the Full refusal at Full: $kind', ({ err, detail }) => {
    const { events, rows } = auditRowsOf('chat-demo-1', err, turnAt('bypassPermissions'));
    expect(events[0]).toMatchObject({
      type: 'error',
      data: {
        code: 'codex_full_hidden_paths_unheld',
        message: FULL_HIDDEN_PATHS_COPY,
        details: expect.stringContaining(detail),
      },
    });
    expect(rows).toHaveLength(1);
  });

  it('stays as it is below Full, and for a folder that went away during the start', () => {
    const gone = rpc(
      'error building bubblewrap command: failed to enumerate unreadable glob paths under /tmp/.git: No such file or directory (os error 2)'
    );
    for (const [err, mode] of [
      [link, 'acceptEdits'],
      [helper, 'acceptEdits'],
      [gone, 'bypassPermissions'],
    ] as const) {
      const { events, rows } = auditRowsOf('chat-demo-1', err, turnAt(mode));
      expect(events[0]).toMatchObject({ type: 'error', data: { code: 'codex_unavailable' } });
      expect(rows).toEqual([]);
    }
  });
});
