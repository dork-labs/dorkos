import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { emitDesktopServerEntry } from '../build-server-entry';

// Use the same Node hook and ASAR writer that the installed electron-builder loads.
const load = createRequire(import.meta.url);
const { builderAsar, builtOwnerEntryDigest, checkPackagedOwner } = load(
  '../windows-opencode-owner.mjs'
);

it('checks the packaged owner against its source build and the actual unpacked bytes', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'desktop-owner-')));
  const app = join(root, 'app');
  const server = join(app, 'dist', 'server');
  const archive = join(root, 'resources', 'app.asar');
  const image = 'opencode-owner-win32-x64.exe';
  const digest = (text: string) => createHash('sha256').update(text).digest('hex');
  const receipt = '{"fixture":"desktop"}';
  const ownerReceipt = digest(receipt);
  try {
    await mkdir(server, { recursive: true });
    await mkdir(join(app, 'src'));
    await writeFile(
      join(app, 'src/server-entry.ts'),
      'export const pin = typeof __OPENCODE_OWNER_RECEIPTS__ === "undefined" ? null : __OPENCODE_OWNER_RECEIPTS__.x64;'
    );
    const options = { desktop: app, plugins: [], version: '0.0.0' };
    await expect(emitDesktopServerEntry({ ...options, ownerReceipt: '' })).rejects.toThrow(
      /digest/
    );
    await emitDesktopServerEntry(options);
    await expect(builtOwnerEntryDigest(app, ownerReceipt)).rejects.toThrow(/missing/);
    await writeFile(join(server, 'opencode-owner-win32-x64.json'), receipt);
    await writeFile(join(server, image), 'sample');
    const { outfile } = await emitDesktopServerEntry({ ...options, ownerReceipt });
    expect((await import(pathToFileURL(outfile).href)).pin).toBe(ownerReceipt);
    await expect(builtOwnerEntryDigest(app, digest('another receipt'))).rejects.toThrow(/missing/);
    const expected = {
      entry: await builtOwnerEntryDigest(app, ownerReceipt),
      image: digest('sample'),
      receipt: ownerReceipt,
      bytes: 6,
    };
    await builderAsar().createPackageWithOptions(app, archive, { unpack: image });
    await checkPackagedOwner(root, expected);
    // Change each actual packed payload while keeping its header hash intact.
    const original = await readFile(archive);
    for (const payload of [Buffer.from(receipt), await readFile(outfile)]) {
      const changed = Buffer.from(original);
      const offset = changed.lastIndexOf(payload);
      expect(offset).toBeGreaterThan(0);
      changed[offset] ^= 1;
      await writeFile(archive, changed);
      await expect(checkPackagedOwner(root, expected)).rejects.toThrow(/does not match/);
    }
    await writeFile(archive, original);
    await writeFile(join(archive + '.unpacked', 'dist', 'server', image), 'change');
    await expect(checkPackagedOwner(root, expected)).rejects.toThrow(/Unpacked OpenCode owner/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
