import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Use the same Node hook and ASAR writer that the installed electron-builder loads.
const load = createRequire(import.meta.url);
const { builderAsar, checkPackagedOwner } = load('../windows-opencode-owner.mjs');

it('checks the packaged owner against its source build and the actual unpacked bytes', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'desktop-owner-')));
  const app = join(root, 'app');
  const server = join(app, 'dist', 'server');
  const archive = join(root, 'resources', 'app.asar');
  const image = 'opencode-owner-win32-x64.exe';
  const digest = (text: string) => createHash('sha256').update(text).digest('hex');
  const expected = { image: digest('sample'), receipt: digest('{}'), bytes: 6 };
  try {
    await mkdir(server, { recursive: true });
    await writeFile(join(server, 'server-entry.mjs'), '');
    await writeFile(join(server, 'opencode-owner-win32-x64.json'), '{}');
    await writeFile(join(server, image), 'sample');
    await builderAsar().createPackageWithOptions(app, archive, { unpack: image });
    await checkPackagedOwner(root, expected);
    // The sole nonempty packed payload is the receipt. Leave its header hash untouched.
    const original = await readFile(archive);
    expect(original.subarray(-2).toString()).toBe('{}');
    await writeFile(archive, Buffer.concat([original.subarray(0, -2), Buffer.from('[]')]));
    await expect(checkPackagedOwner(root, expected)).rejects.toThrow(/does not match/);
    await writeFile(archive, original);
    await writeFile(join(archive + '.unpacked', 'dist', 'server', image), 'change');
    await expect(checkPackagedOwner(root, expected)).rejects.toThrow(/Unpacked OpenCode owner/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
