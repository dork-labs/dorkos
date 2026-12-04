import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, access, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installArtifact } from '../artifact-installer.js';
import { copyGuestPluginArchive } from '../guest-plugin-archive.js';
import archive from '../opencode-plugin-archive.json' with { type: 'json' };
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'computer-artifact-'));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});
const bytes = Buffer.from('official archive bytes');
const artifact = {
  url: 'https://official.example/artifact',
  sha256: createHash('sha256').update(bytes).digest('hex'),
  maxBytes: 1024,
};

it('packages only the exact guest archive, even on a rebuild', async () => {
  const source = join(root, 'apps/server/src/services/computers/backend');
  const output = join(root, 'dist/server');
  await mkdir(source, { recursive: true });
  await mkdir(output, { recursive: true });
  const pin = { ...archive, bytes: bytes.length, sha256: artifact.sha256 };
  const input = join(source, pin.filename);
  const target = join(output, pin.filename);
  const copy = () => copyGuestPluginArchive(root, output, pin);

  const otherVersion = {
    ...pin,
    version: '0.0.0',
    filename: 'opencode-plugin-0.0.0-linux-arm64.tar.gz',
  };
  await expect(copyGuestPluginArchive(root, output, otherVersion)).rejects.toThrow(
    'guest executable pin'
  );
  await expect(copy()).rejects.toMatchObject({ code: 'ENOENT' });
  await writeFile(input, bytes);
  await expect(copy()).rejects.toMatchObject({ code: 'ENOENT' });
  const notices = 'opencode-plugin-NOTICES.md';
  await writeFile(join(source, notices), '');
  await expect(copy()).rejects.toThrow('guest plugin notices');
  await expect(access(target)).rejects.toMatchObject({ code: 'ENOENT' });
  await writeFile(join(source, notices), 'Fixture notice');
  await copy();
  expect(await readFile(target)).toEqual(bytes);
  expect(await readFile(join(output, notices), 'utf8')).toBe('Fixture notice');

  for (const changed of [bytes.subarray(1), Buffer.alloc(bytes.length)]) {
    await writeFile(input, changed);
    await expect(copy()).rejects.toThrow('guest plugin archive');
    expect(await readFile(target)).toEqual(bytes);
  }
});

describe('pinned artifact installation', () => {
  it('publishes verified bytes and re-verifies its cache', async () => {
    const fetcher = vi.fn(async () => new Response(bytes));
    vi.stubGlobal('fetch', fetcher);
    const path = join(root, 'archive');
    await installArtifact(artifact, path);
    await installArtifact(artifact, path);
    expect(await readFile(path)).toEqual(bytes);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects mismatched hashes without publishing an archive', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('unexpected'))
    );
    const path = join(root, 'archive');
    await expect(installArtifact(artifact, path)).rejects.toThrow('digest mismatch');
    await expect(access(path)).rejects.toThrow();
  });
  it('refuses HTTPS downgrade redirects and bounded size overflow', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://unsafe.example/archive' },
          })
      )
    );
    await expect(installArtifact(artifact, join(root, 'archive'))).rejects.toThrow('HTTPS');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(Buffer.alloc(2048)))
    );
    await expect(installArtifact(artifact, join(root, 'archive'))).rejects.toThrow('size limit');
  });
});
