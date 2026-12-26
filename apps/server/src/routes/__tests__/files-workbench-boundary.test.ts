import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

// Unlike files-workbench.test.ts, this suite uses the REAL boundary module and
// REAL on-disk symlinks so that `..` / symlink-parent escapes are exercised end
// to end. These are the tests that catch the symlinked-parent write-escape
// (C1): a not-yet-existing target under `cwd/link -> /outside` string-contains
// `cwd` but resolves outside it. Only tunnel/config are stubbed (they are
// unrelated to path safety and would otherwise touch real state at app boot).
vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: {
    status: { enabled: false, connected: false, url: null, port: null, startedAt: null },
  },
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));
// The one non-path-safety stub: reveal's side effect is opening a desktop file
// manager, which a test must never do. Mocked so "did the boundary stop it?"
// can be asked as "was the launcher reached at all?".
vi.mock('../../lib/reveal-in-file-manager.js', () => ({
  revealInFileManager: vi.fn().mockResolvedValue(undefined),
}));

import request, { type Test } from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { composedListener } from '../../http/__tests__/composed-listener.js';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { filesDomain } from '../../services/core/directory/file-capabilities.js';
import { testFileDeps } from '../../http/__tests__/file-deps.js';
import { initBoundary } from '../../lib/boundary.js';
import { revealInFileManager } from '../../lib/reveal-in-file-manager.js';

const admission = new MainRequestAdmission();
// Routed as the running server routes: the moved groups answer from Hono.
// The JSON file doors are capabilities the mount serves (DOR-4978).
const testServer = listeningServer(
  composedListener(admission, {
    capabilities: composeRegistry([filesDomain], { logger: noopLogger, ...testFileDeps() }),
  })
);

describe('Workbench file routes — real boundary + symlink escapes', () => {
  let root: string; // the global boundary
  let cwd: string; // the session working dir (inside root)
  let outside: string; // a sibling dir inside the boundary but OUTSIDE cwd

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dork-real-')));
    await initBoundary(root);
    cwd = path.join(root, 'project');
    outside = path.join(root, 'outside');
    await fs.mkdir(cwd);
    await fs.mkdir(outside);
    // A symlink inside cwd that points at a directory outside cwd.
    await fs.symlink(outside, path.join(cwd, 'link'), 'dir');
    vi.mocked(revealInFileManager).mockClear();
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it.each<[string, () => Test]>([
    [
      'create file',
      () => request(testServer).post('/api/files').send({ cwd, path: 'f/x', type: 'file' }),
    ],
    [
      'create folder',
      () => request(testServer).post('/api/files').send({ cwd, path: 'f/x', type: 'dir' }),
    ],
    ['delete', () => request(testServer).delete('/api/files').query({ cwd, path: 'f/x' })],
    [
      'rename',
      () => request(testServer).post('/api/files/rename').send({ cwd, from: 'src', to: 'f/x' }),
    ],
    [
      'rename, deeper',
      () => request(testServer).post('/api/files/rename').send({ cwd, from: 'src', to: 'f/x/y' }),
    ],
    [
      'copy',
      () => request(testServer).post('/api/files/copies').send({ cwd, from: 'src', to: 'f/x' }),
    ],
    ['content', () => request(testServer).get('/api/files/content').query({ cwd, path: 'f/x' })],
    ['raw', () => request(testServer).get('/api/files/raw').query({ cwd, path: 'f/x.png' })],
    [
      'save',
      () =>
        request(testServer)
          .put('/api/files/content')
          .send({ cwd, path: 'f/x', content: 'y', expectedContent: 'x' }),
    ],
    [
      'create file, deeper',
      () => request(testServer).post('/api/files').send({ cwd, path: 'f/a/x', type: 'file' }),
    ],
    [
      'create folder, deeper',
      () => request(testServer).post('/api/files').send({ cwd, path: 'f/a/x', type: 'dir' }),
    ],
    [
      'copy, deeper',
      () => request(testServer).post('/api/files/copies').send({ cwd, from: 'src', to: 'f/a/x' }),
    ],
  ])('%s refuses a path that runs through a file (400)', async (_name, send) => {
    await fs.writeFile(path.join(cwd, 'f'), 'kept');
    await fs.writeFile(path.join(cwd, 'src'), 'x');
    const res = await send();
    expect(res.status).toBe(400);
    expect(res.body.detail).toBe('That path can’t be followed.');
    expect(await fs.readFile(path.join(cwd, 'f'), 'utf8')).toBe('kept');
    expect(await fs.readFile(path.join(cwd, 'src'), 'utf8')).toBe('x');
  });

  it('POST create through a symlinked parent cannot escape cwd (403)', async () => {
    const res = await request(testServer)
      .post('/api/files')
      .send({ cwd, path: 'link/pwned.txt', type: 'file', content: 'x' });
    expect(res.status).toBe(403);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.code).toBe('outside_boundary');
    // The answer never names a path, inside or out.
    expect(res.body.detail).toBe('Pick a folder inside the ones DorkOS may use.');
    // The write did NOT land outside cwd.
    await expect(fs.access(path.join(outside, 'pwned.txt'))).rejects.toThrow();
  });

  it('POST rename with a target through a symlinked parent cannot escape cwd (403)', async () => {
    await fs.writeFile(path.join(cwd, 'src.txt'), 'x\n');
    const res = await request(testServer)
      .post('/api/files/rename')
      .send({ cwd, from: 'src.txt', to: 'link/pwned.txt' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
    await expect(fs.access(path.join(outside, 'pwned.txt'))).rejects.toThrow();
    // Source is untouched.
    expect(await fs.readFile(path.join(cwd, 'src.txt'), 'utf8')).toBe('x\n');
  });

  it('GET content through a symlinked parent cannot read outside cwd (403)', async () => {
    await fs.writeFile(path.join(outside, 'secret.txt'), 'top secret\n');
    const res = await request(testServer)
      .get('/api/files/content')
      .query({ cwd, path: 'link/secret.txt' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
  });

  it('DELETE through a symlinked parent cannot remove outside cwd (403)', async () => {
    await fs.writeFile(path.join(outside, 'keep.txt'), 'keep\n');
    const res = await request(testServer)
      .delete('/api/files')
      .query({ cwd, path: 'link/keep.txt' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
    // The outside file survives.
    expect(await fs.readFile(path.join(outside, 'keep.txt'), 'utf8')).toBe('keep\n');
  });

  it('GET tree does not recurse THROUGH a symlinked directory (no metadata disclosure)', async () => {
    await fs.writeFile(path.join(outside, 'secret.txt'), 'top secret\n');
    const res = await request(testServer).get('/api/files/tree').query({ cwd, depth: '3' });
    expect(res.status).toBe(200);
    const paths = res.body.entries.map((e: { path: string }) => e.path);
    // The symlink itself is listed at the top level...
    expect(paths).toContain('link');
    // ...but its (outside) contents are never walked.
    expect(paths).not.toContain('link/secret.txt');
    const link = res.body.entries.find((e: { name: string }) => e.name === 'link');
    expect(link.isSymlink).toBe(true);
  });

  it('GET tree with a ../ path param is rejected (403)', async () => {
    const res = await request(testServer).get('/api/files/tree').query({ cwd, path: '../outside' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
  });

  it('rejects a null-byte path with 400', async () => {
    // Build the query by hand — a literal %00 in the path that Express decodes to
    // a NUL byte, which validateBoundary must reject.
    const qs = `cwd=${encodeURIComponent(cwd)}&path=a%00b.txt`;
    const res = await request(testServer).get(`/api/files/content?${qs}`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });

  it('POST copy with a target through a symlinked parent cannot escape cwd (403)', async () => {
    await fs.writeFile(path.join(cwd, 'src.txt'), 'x\n');
    const res = await request(testServer)
      .post('/api/files/copies')
      .send({ cwd, from: 'src.txt', to: 'link/pwned.txt' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
    // Nothing was written outside cwd, and the source is untouched.
    await expect(fs.access(path.join(outside, 'pwned.txt'))).rejects.toThrow();
    expect(await fs.readFile(path.join(cwd, 'src.txt'), 'utf8')).toBe('x\n');
  });

  it('POST copy with a ../ source cannot read outside cwd (403)', async () => {
    await fs.writeFile(path.join(outside, 'secret.txt'), 'top secret\n');
    const res = await request(testServer)
      .post('/api/files/copies')
      .send({ cwd, from: '../outside/secret.txt', to: 'stolen.txt' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
    await expect(fs.access(path.join(cwd, 'stolen.txt'))).rejects.toThrow();
  });

  it('POST reveal through a symlinked parent never reaches the file manager (403)', async () => {
    await fs.writeFile(path.join(outside, 'secret.txt'), 'top secret\n');
    const res = await request(testServer)
      .post('/api/files/reveal')
      .send({ cwd, path: 'link/secret.txt' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
    // The boundary is what stops it — the launcher is never handed a path.
    expect(revealInFileManager).not.toHaveBeenCalled();
  });

  it('POST reveal with a ../ path never reaches the file manager (403)', async () => {
    const res = await request(testServer)
      .post('/api/files/reveal')
      .send({ cwd, path: '../outside' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
    expect(revealInFileManager).not.toHaveBeenCalled();
  });

  it('allows a legitimate create inside cwd (control: boundary is not over-eager)', async () => {
    const res = await request(testServer)
      .post('/api/files')
      .send({ cwd, path: 'nested/ok.txt', type: 'file', content: 'fine' });
    expect(res.status).toBe(201);
    expect(await fs.readFile(path.join(cwd, 'nested', 'ok.txt'), 'utf8')).toBe('fine');
  });
});

// Security's DOR-3522 proof, kept beside the other real-boundary escapes so it
// shares this file's stubs: media and text reads never follow a link that
// leaves the agent's folder, even to a volume outside the boundary.
describe('DOR-3522 proof: media and content reads through a symlinked folder', () => {
  let root: string; // the global boundary (stands in for the home folder)
  let cwd: string; // the agent's folder
  let volume: string; // stands in for an external drive: outside the boundary entirely
  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dor3522-home-')));
    volume = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dor3522-volume-')));
    await initBoundary(root);
    cwd = path.join(root, 'media-manager');
    await fs.mkdir(cwd);
    await fs.mkdir(path.join(volume, 'exports'));
    await fs.writeFile(path.join(volume, 'exports', 'clip.mp4'), Buffer.from('not really a video'));
    await fs.writeFile(path.join(volume, 'exports', 'notes.txt'), 'outside text\n');
    await fs.symlink(path.join(volume, 'exports'), path.join(cwd, 'library-exports'), 'dir');
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(volume, { recursive: true, force: true });
  });
  it('GET /raw (video) through the link is 403 and serves no bytes', async () => {
    const res = await request(testServer)
      .get('/api/files/raw')
      .query({ cwd, path: 'library-exports/clip.mp4' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
  });
  it('GET /raw with the absolute target path is 403', async () => {
    const res = await request(testServer)
      .get('/api/files/raw')
      .query({ cwd, path: path.join(volume, 'exports', 'clip.mp4') });
    expect(res.status).toBe(403);
  });
  it('GET /content through the link is 403', async () => {
    const res = await request(testServer)
      .get('/api/files/content')
      .query({ cwd, path: 'library-exports/notes.txt' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
  });
  it('control: a real video inside the folder is served (200)', async () => {
    await fs.writeFile(path.join(cwd, 'own.mp4'), Buffer.from('mine'));
    const res = await request(testServer).get('/api/files/raw').query({ cwd, path: 'own.mp4' });
    expect(res.status).toBe(200);
  });
});
