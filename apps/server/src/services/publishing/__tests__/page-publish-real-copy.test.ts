/**
 * PP6, end to end (spec `publish-and-share` §5.2, §19): `page.publish` with the
 * real copy port, the copy maker's real walk and its protected-files check
 * wired as startup wires it, against DorkOS Publish's own test service. A
 * secret in Juniper's folder never reaches the service, and the publisher is
 * told each file left out. PP24, the same way: a doc holding a script, a
 * handler, a relative picture and an outside one is sent as one rendered
 * `index.html` and its picture, never its markdown. Made-up names and a
 * made-up secret.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerPublishCopyCheck } from '../../../startup/publishing/publishing-copy.js';
import { setProtectedAccountRoots } from '../../core/protected-paths/protected-path-roots.js';
import { checkPathsForPublish, walkFolderForPublish } from '../../publishing-copy/index.js';
import { createLocalCopyPort, type PublishCopyPort } from '../copy-port.js';
import { testDocThread } from './doc-thread-fixture.js';
import { JUNIPER_ID, asAgentAt, refused, usePageHarness } from './page-fixtures.js';

const SECRET_LINE = 'API_TOKEN=made-up-secret-in-dot-env';
/** Built in pieces so no scanner reads this file as holding a key. */
const PEM = (marker: string) =>
  `-----BEGIN ${'PRIVATE'} KEY-----\n${marker}\n-----END ${'PRIVATE'} KEY-----\n`;
const PEM_MARKER = 'madeUpDeployKeyBytes0001';
const LINKED_MARKER = 'madeUpLinkedKeyBytes0002';

let base = '';
let agent = '';
let real: PublishCopyPort | undefined;

/** The real port, built once the temp folder exists. */
const port: PublishCopyPort = { copy: (request) => real!.copy(request) };

/** Write a file under a folder, making its folders. */
async function put(root: string, rel: string, body: string): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body);
}

beforeAll(async () => {
  setProtectedAccountRoots(() => []);
  registerPublishCopyCheck();
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'publish-pp6-')));
  agent = path.join(base, 'agents', 'juniper');
  const dorkHome = path.join(base, 'dork-home');
  await fs.mkdir(dorkHome);
  real = createLocalCopyPort(
    dorkHome,
    {
      walk: walkFolderForPublish,
      checkPaths: checkPathsForPublish,
    },
    testDocThread()
  );
  await put(agent, 'site/index.html', '<h1>Q3 deck</h1>');
  await put(agent, 'site/.env', `${SECRET_LINE}\n`);
  await put(agent, 'site/deploy.pem', PEM(PEM_MARKER));
  await put(base, 'keys/deploy-key.txt', PEM(LINKED_MARKER));
  await put(
    agent,
    'notes/plan.md',
    [
      '# The Q3 plan',
      '',
      'Hello <script>alert("doc-script")</script> <img src=x onerror="alert(1)">',
      '',
      '![chart](pics/chart.png) ![remote](https://cdn.example/remote.png)',
      '',
      '[run](javascript:alert(1)) [site](https://example.com)',
    ].join('\n')
  );
  await put(agent, 'notes/pics/chart.png', 'made-up-png-bytes');
  if (process.platform === 'win32') return;
  await fs.symlink(path.join(base, 'keys', 'deploy-key.txt'), path.join(agent, 'site', 'key.txt'));
});

afterAll(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

const h = usePageHarness({ copy: port, agents: {} });

describe.skipIf(process.platform === 'win32')(
  'publishing a folder that holds secrets (PP6)',
  () => {
    it('uploads none of their bytes, and names each file left out', async () => {
      h.build({ agents: { [JUNIPER_ID]: agent } });
      const published = await h.publish(asAgentAt(agent), { kind: 'web_files', path: 'site' });
      expect(published.files).toEqual([
        { path: 'index.html', size: 16, contentType: 'text/html; charset=utf-8' },
      ]);
      // The protected list is asked before the name rules, so the two secrets read as protected.
      expect(published.leftOut).toEqual([
        { path: '.env', reason: 'protected', words: 'a protected file' },
        { path: 'deploy.pem', reason: 'protected', words: 'a protected file' },
        { path: 'key.txt', reason: 'symlink', words: 'a link to another file' },
      ]);
      const blobs = [...h.service.heldBlobs('acct_maya').values()];
      expect(blobs).toHaveLength(1);
      const sent = blobs.map((bytes) => Buffer.from(bytes).toString('utf8')).join('\n');
      for (const secret of [SECRET_LINE, 'made-up-secret', PEM_MARKER, LINKED_MARKER, 'PRIVATE']) {
        expect(sent).not.toContain(secret);
      }
    });
  }
);

describe('publishing a doc (PP24)', () => {
  it('sends one rendered page and its picture: no script, no handler, no markdown', async () => {
    h.build({ agents: { [JUNIPER_ID]: agent } });
    const published = await h.publish(asAgentAt(agent), { kind: 'doc', path: 'notes/plan.md' });
    expect(published.files).toEqual([
      expect.objectContaining({ path: 'index.html', contentType: 'text/html; charset=utf-8' }),
      expect.objectContaining({ path: 'pics/chart.png' }),
    ]);
    const blobs = [...h.service.heldBlobs('acct_maya').values()].map((bytes) =>
      Buffer.from(bytes).toString('utf8')
    );
    expect(blobs).toHaveLength(2);
    const page = blobs.find((text) => text.startsWith('<!doctype html>'));
    expect(page).toBeDefined();
    expect(page).toContain('<h1>The Q3 plan</h1>');
    expect(page).toContain('<img src="pics/chart.png" alt="chart">');
    expect(page).toContain('<a href="https://cdn.example/remote.png" rel="noopener noreferrer">');
    expect(page).toContain('<a href="https://example.com" rel="noopener noreferrer">site</a>');
    expect(page).toContain('<strong>Made with DorkOS, not by DorkOS.</strong>');
    // The tags are dropped; the words between them stay as plain text.
    expect(page).toContain('<p>Hello alert("doc-script") </p>');
    for (const unsafe of ['<script', 'onerror', 'javascript:', '# The Q3 plan']) {
      expect(page).not.toContain(unsafe);
    }
  });

  it('counts the limits on the rendered page, not on the markdown it came from', async () => {
    // The markdown and its picture fit; the rendered page, with its stylesheet, does not.
    h.build({
      agents: { [JUNIPER_ID]: agent },
      deps: () => ({ copyLimits: () => ({ versionBytes: 1_000, versionFiles: 100 }) }),
    });
    const source = { kind: 'doc', path: 'notes/plan.md' };
    const answer = await h.call('page.preview', { source }, asAgentAt(agent));
    expect(refused(answer)).toMatchObject({
      code: 'PAGE_PUBLISH_LIMIT',
      limit: 'version_bytes',
      max: 1_000,
    });
  });
});
