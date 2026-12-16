/**
 * The one port over this computer's copy maker (spec `publish-and-share` §5.1,
 * §5.4), real end to end: the copy maker's own walk and path-list check, its
 * protected-files check wired as startup wires it, on a real temp folder. A
 * source outside the agent's folder answers `not_found`, the very answer a
 * missing one gets; a markdown doc is copied with the pictures it names inside
 * its own folder, and nothing else. Made-up names.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerPublishCopyCheck } from '../../../startup/publishing/publishing-copy.js';
import { setProtectedAccountRoots } from '../../core/protected-paths/protected-path-roots.js';
import { checkPathsForPublish, walkFolderForPublish } from '../../publishing-copy/index.js';
import { createLocalCopyPort, type PublishCopyRequest } from '../copy-port.js';
import { testDocThread } from './doc-thread-fixture.js';

const LIMITS = { versionBytes: 1_000_000, versionFiles: 100 };

let base: string;
let agent: string;
let port: ReturnType<typeof createLocalCopyPort>;

/** Write a file under a folder, making its folders. */
async function put(root: string, rel: string, body = 'x'): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body);
}

/** Copy one source from Juniper's folder, or from another folder named for it. */
function copy(rel: string, kind: PublishCopyRequest['kind'] = 'web_files', agentFolder = agent) {
  return port.copy({ agentFolder, path: rel, kind, limits: LIMITS });
}

beforeAll(async () => {
  setProtectedAccountRoots(() => []);
  registerPublishCopyCheck();
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'publish-port-')));
  agent = path.join(base, 'agents', 'juniper');
  const dorkHome = path.join(base, 'dork-home');
  await fs.mkdir(dorkHome);
  port = createLocalCopyPort(
    dorkHome,
    {
      walk: walkFolderForPublish,
      checkPaths: checkPathsForPublish,
    },
    testDocThread()
  );
  await put(agent, 'deck/index.html', '<h1>Q3 deck</h1>');
  await put(agent, '..foo/index.html', '<h1>two dots, inside</h1>');
  await put(agent, 'notes/plan.md', '# The Q3 plan');
  await put(agent, 'notes/other.html', '<p>not part of the doc</p>');
  await put(
    agent,
    'notes/report.md',
    [
      '# Report',
      '![chart](pics/chart.png) ![again](./pics/chart.png) ![ref][r]',
      '![remote](https://cdn.example/a.png) ![gone](pics/gone.png) ![up](../secret.png)',
      '![vector](pics/diagram.svg) ![key](pics/.hidden.png) ![linked](pics/linked.png)',
      '',
      '[r]: pics/photo.jpg',
    ].join('\n')
  );
  await put(agent, 'notes/pics/chart.png', 'png');
  await put(agent, 'notes/pics/photo.jpg', 'jpg');
  await put(agent, 'notes/pics/unnamed.png', 'not named by the doc');
  await put(agent, 'notes/pics/diagram.svg', '<svg/>');
  await put(agent, 'notes/pics/.hidden.png', 'hidden');
  await put(agent, 'secret.png', 'above the doc');
  await put(agent, 'notes/deep.md', '>'.repeat(5000) + ' x');
  await put(base, 'agents/maya-notes/index.html', '<h1>another folder</h1>');
  await put(base, 'outside/index.html', '<h1>outside</h1>');
  await put(base, 'outside/plan.md', '# outside');
  // An absolute path, joined to the folder as if relative, would land here.
  await put(agent, `${path.join(agent, 'deck').slice(1)}/index.html`, '<h1>nested</h1>');
  if (process.platform === 'win32') return;
  await fs.symlink(path.join(base, 'outside'), path.join(agent, 'out-link'));
  await fs.symlink(path.join(base, 'outside', 'plan.md'), path.join(agent, 'out-plan.md'));
  await fs.symlink(agent, path.join(base, 'juniper-link'));
  await fs.symlink(
    path.join(base, 'outside', 'index.html'),
    path.join(agent, 'notes/pics/linked.png')
  );
});

afterAll(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

describe('a markdown doc (M1)', () => {
  it('is copied as its one file, read as markdown, from its own folder', async () => {
    const answer = await copy('notes/plan.md', 'doc');
    expect(answer).toMatchObject({ ok: true, leftOut: [] });
    if (!answer.ok) return;
    expect(answer.files.map(({ path: p, contentType }) => [p, contentType])).toEqual([
      ['plan.md', 'text/markdown; charset=utf-8'],
    ]);
  });

  it.skipIf(process.platform === 'win32')(
    'copies the pictures it names inside its folder, and reads no other file',
    async () => {
      const answer = await copy('notes/report.md', 'doc');
      expect(answer.ok).toBe(true);
      if (!answer.ok) return;
      expect(answer.files.map((file) => file.path)).toEqual([
        'pics/chart.png',
        'pics/photo.jpg',
        'report.md',
      ]);
      expect(answer.leftOut.map(({ path: p, reason }) => [p, reason])).toEqual([
        ['pics/.hidden.png', 'hidden_or_tool'],
        ['pics/linked.png', 'symlink'],
      ]);
    }
  );

  it('refuses a doc that would hold the parser up, before reading any picture', async () => {
    expect(await copy('notes/deep.md', 'doc')).toEqual({
      ok: false,
      code: 'not_publishable',
      reason: 'doc_too_complex',
      path: 'deep.md',
    });
  });

  it('is not a folder, and a folder is not a doc', async () => {
    const missing = await copy('notes/nope.md', 'doc');
    expect(missing).toEqual({ ok: false, code: 'not_found' });
    expect(await copy('notes', 'doc')).toEqual(missing);
    expect(await copy('notes/plan.md')).toEqual(missing);
  });
});

describe.skipIf(process.platform === 'win32')('a source outside the agent`s folder (S1)', () => {
  it.each([
    ['the folder above', '..', 'web_files'],
    ['a folder beside it', '../maya-notes', 'web_files'],
    ['a link leading out', 'out-link', 'web_files'],
    ['a doc linked from outside', 'out-plan.md', 'doc'],
    ['an absolute path', '', 'web_files'],
  ] as const)(
    'answers not_found for %s, exactly as for a missing one',
    async (_what, rel, kind) => {
      const missing = await copy('nope', kind);
      expect(missing).toEqual({ ok: false, code: 'not_found' });
      expect(await copy(rel || path.join(agent, 'deck'), kind)).toEqual(missing);
    }
  );

  it('copies a folder whose name starts with two dots, which is inside', async () => {
    expect(await copy('..foo')).toMatchObject({ ok: true, files: [{ path: 'index.html' }] });
  });

  it('copies from an agent folder that is itself a link, by its real path', async () => {
    const answer = await copy('deck', 'web_files', path.join(base, 'juniper-link'));
    expect(answer).toMatchObject({ ok: true, files: [{ path: 'index.html' }] });
  });
});
