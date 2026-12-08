import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// Relative on purpose: a self-import through the export map is TS2209 without `rootDir`.
// The first test still proves `@dorkos/server/windows-owner` resolves to this file.
import {
  windowsHostOwnerResolver,
  windowsOwnerResolver,
} from '../../../../startup/runtimes/opencode-sidecar.js';
import { resolveWindowsSidecarOwner } from '../sidecar-owner/windows-resource.js';

const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'sidecar-resource-')));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function layout(architecture: 'x64' | 'arm64', desktop = false) {
  const server = desktop ? join(root, 'app.asar', 'dist', 'server') : join(root, 'dist', 'server');
  const physical = desktop ? join(root, 'app.asar.unpacked', 'dist', 'server') : server;
  await mkdir(server, { recursive: true });
  await mkdir(physical, { recursive: true });
  const moduleUrl = pathToFileURL(join(server, desktop ? 'server-entry.mjs' : 'index.js')).href;
  const stem = `opencode-owner-win32-${architecture}`;
  const image = join(physical, `${stem}.exe`);
  const manifest = join(server, `${stem}.json`);
  const machine = architecture === 'x64' ? 0x8664 : 0xaa64;

  // Only headers. There is no executable code in the fixture.
  const bytes = Buffer.alloc(64 + 24 + 240 + 40);
  bytes.write('MZ');
  bytes.writeUInt32LE(64, 60);
  bytes.write('PE\0\0', 64);
  bytes.writeUInt16LE(machine, 68);
  bytes.writeUInt16LE(1, 70);
  bytes.writeUInt16LE(240, 84);
  bytes.writeUInt16LE(0x0002, 86);
  bytes.writeUInt16LE(0x020b, 88);
  bytes.writeUInt16LE(3, 156);
  await writeFile(image, bytes);
  const receipt = {
    origin: 'dorkos/opencode-owner',
    sourceOrigin: 'packages/test-utils/native/windows-run-custody',
    protocolVersion: 1,
    architecture,
    machine,
    sourceSha256: { 'guardian.c': digest('synthetic') },
    compiler: '19.44.35217',
    sdk: '10.0.26100.0',
    artifactSha256: digest(bytes),
    artifactBytes: bytes.length,
  };
  async function prepare(changes: Partial<typeof receipt> = {}) {
    const record = JSON.stringify({ ...receipt, ...changes }) + '\n';
    await writeFile(manifest, record);
    return { architecture, moduleUrl, manifestSha256: digest(record) };
  }
  const selection = await prepare();
  return { image, manifest, bytes, prepare, selection };
}

describe('packaged Windows OpenCode owner', () => {
  it('exposes the same server-owned lazy entry without creating a missing data home', async () => {
    const entry = createRequire(import.meta.url).resolve('@dorkos/server/windows-owner');
    expect(entry.replaceAll('\\', '/')).toMatch(
      /apps\/server\/src\/startup\/runtimes\/opencode-sidecar\.ts$/
    );
    const missing = join(root, 'missing-owned-home');
    const resolve = windowsHostOwnerResolver(missing);
    if (process.arch === 'x64' || process.arch === 'arm64') {
      expect(resolve).toBeTypeOf('function');
      await expect(readFile(missing)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(resolve!()).rejects.toMatchObject({ code: 'ENOENT' });
    } else expect(resolve).toBeUndefined();
    await expect(readFile(missing)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('selects the matching startup pin and keeps a missing build unavailable', async () => {
    const { image, selection } = await layout('arm64');
    const { moduleUrl, manifestSha256 } = selection;
    const pins = { x64: digest('other build'), arm64: manifestSha256 };
    expect(windowsOwnerResolver(moduleUrl, 'ia32', pins)).toBeUndefined();
    const resolve = windowsOwnerResolver(moduleUrl, 'arm64', pins)!;
    await expect(resolve()).resolves.toBe(image);
    await rm(image);
    await expect(resolve()).rejects.toMatchObject({ code: 'ENOENT' });
    for (const missing of [undefined, { x64: pins.x64 }]) {
      await expect(windowsOwnerResolver(moduleUrl, 'arm64', missing)!()).rejects.toThrow(
        'Missing build digest'
      );
    }
  });

  it('selects each adjacent CLI architecture and checks its bytes on every managed start', async () => {
    const layouts = [await layout('x64'), await layout('arm64')];
    for (const { image, bytes, selection } of layouts) {
      await expect(resolveWindowsSidecarOwner(selection)).resolves.toBe(image);
      bytes[bytes.length - 1]++;
      await writeFile(image, bytes);
      await expect(resolveWindowsSidecarOwner(selection)).rejects.toThrow('image differs');
      await rm(image);
      await expect(resolveWindowsSidecarOwner(selection)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  it('uses the packed Desktop receipt but requires the unpacked image', async () => {
    const { image, manifest, selection } = await layout('x64', true);
    await expect(resolveWindowsSidecarOwner(selection)).resolves.toBe(image);
    await rename(image, manifest.replace(/\.json$/, '.exe'));
    await expect(resolveWindowsSidecarOwner(selection)).rejects.toThrow('Missing unpacked');
  });

  it('requires a separate build digest and a receipt for this product and protocol', async () => {
    const { selection, prepare } = await layout('x64');
    await expect(resolveWindowsSidecarOwner({ ...selection, manifestSha256: '' })).rejects.toThrow(
      'Missing build digest'
    );
    const wrongProduct = await prepare({ origin: 'fixture' });
    await expect(resolveWindowsSidecarOwner(selection)).rejects.toThrow('receipt differs');
    await expect(resolveWindowsSidecarOwner(wrongProduct)).rejects.toThrow('Invalid');
    await expect(resolveWindowsSidecarOwner(await prepare({ protocolVersion: 2 }))).rejects.toThrow(
      'Invalid'
    );
  });

  it('requires matching length, architecture and console headers even for pinned bytes', async () => {
    const { image, bytes, prepare } = await layout('arm64');
    await expect(
      resolveWindowsSidecarOwner(await prepare({ artifactBytes: bytes.length + 1 }))
    ).rejects.toThrow('size differs');
    await expect(
      resolveWindowsSidecarOwner(await prepare({ architecture: 'x64' }))
    ).rejects.toThrow('Invalid');
    for (const [offset, value] of [
      [68, 0x8664],
      [156, 2],
    ]) {
      const other = Buffer.from(bytes);
      other.writeUInt16LE(value, offset);
      await writeFile(image, other);
      const selection = await prepare({ artifactSha256: digest(other) });
      await expect(resolveWindowsSidecarOwner(selection)).rejects.toThrow('image differs');
    }
  });
});

/** A checkout-relative builder that returns synthetic headers without starting a process. */
async function devCheckout(
  architecture: 'x64' | 'arm64',
  { invalidDigest = false, failOnce = false } = {}
) {
  const { bytes, manifest, selection } = await layout(architecture);
  const receipt = await readFile(manifest, 'utf8');
  const checkout = join(root, 'checkout');
  const scripts = join(checkout, 'scripts');
  const dorkHome = join(root, 'data');
  const directory = join(dorkHome, 'runtime-child-bundles', `opencode-owner-win32-${architecture}`);
  await mkdir(scripts, { recursive: true });
  await mkdir(dorkHome);
  const calls = join(scripts, 'builds.txt');
  await writeFile(calls, '');
  await writeFile(
    join(scripts, 'windows-opencode-owner.mjs'),
    `
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
let attempts = 0;
export async function buildWindowsOpenCodeOwner({ architecture, scratchRoot }) {
  await appendFile(new URL('builds.txt', import.meta.url), architecture + '\\n');
  await writeFile(join(scratchRoot, 'fixture-compiler-output'), '');
  if (++attempts === 1 && ${failOnce}) throw new Error('Fixture compiler failed once');
  return {
    artifact: Buffer.from(${JSON.stringify(bytes.toString('hex'))}, 'hex'),
    receipt: Buffer.from(${JSON.stringify(receipt)}, 'utf8'),
    receiptSha256: ${JSON.stringify(invalidDigest ? digest('invalid') : selection.manifestSha256)},
  };
}
`
  );
  const entry = (...parts: string[]) => pathToFileURL(join(checkout, ...parts)).href;
  return { calls, directory, dorkHome, entry, bytes };
}

describe('Windows OpenCode owner in a source checkout', () => {
  it.each([
    ['x64', 'src', 'opencode-sidecar.ts'],
    ['arm64', 'dist', 'opencode-sidecar.js'],
  ] as const)('builds and verifies one %s pair for the %s server', async (arch, folder, file) => {
    const { calls, directory, dorkHome, entry, bytes } = await devCheckout(arch);
    const url = entry('apps', 'server', folder, 'startup', 'runtimes', file);
    const image = join(directory, `opencode-owner-win32-${arch}.exe`);
    const receipt = `opencode-owner-win32-${arch}.json`;
    await mkdir(join(directory, '.building'), { recursive: true });
    await writeFile(join(directory, '.building', 'interrupted-build'), '');
    await writeFile(image, 'old cache');
    await writeFile(join(directory, receipt), 'old receipt');

    const resolve = windowsOwnerResolver(url, arch, undefined, dorkHome)!;
    const again = windowsOwnerResolver(url, arch, undefined, dorkHome)!;
    await expect(Promise.all([resolve(), again()])).resolves.toEqual([image, image]);
    expect(await readFile(calls, 'utf8')).toBe(`${arch}\n`);
    expect((await readdir(directory)).sort()).toEqual([
      `opencode-owner-win32-${arch}.exe`,
      receipt,
    ]);
    expect(await readFile(image)).toEqual(bytes);
    bytes[bytes.length - 1]++;
    await writeFile(image, bytes);
    await expect(resolve()).rejects.toThrow('image differs');
    expect(await readFile(calls, 'utf8')).toBe(`${arch}\n`);
  });

  it('rejects each failed verification without publishing a pair', async () => {
    const { calls, directory, dorkHome, entry } = await devCheckout('x64', { invalidDigest: true });
    const url = entry('apps', 'server', 'src', 'startup', 'runtimes', 'opencode-sidecar.ts');
    const resolve = windowsOwnerResolver(url, 'x64', undefined, dorkHome)!;
    await expect(resolve()).rejects.toThrow('receipt differs');
    await expect(resolve()).rejects.toThrow('receipt differs');
    expect(await readFile(calls, 'utf8')).toBe('x64\nx64\n');
    expect(await readdir(directory)).toEqual([]);
  });

  it('recovers from a failed first compile and verifies the retry once', async () => {
    const { calls, directory, dorkHome, entry, bytes } = await devCheckout('x64', {
      failOnce: true,
    });
    const url = entry('apps', 'server', 'src', 'startup', 'runtimes', 'opencode-sidecar.ts');
    const resolve = windowsOwnerResolver(url, 'x64', undefined, dorkHome)!;
    await expect(resolve()).rejects.toThrow('Fixture compiler failed once');
    expect(await readdir(directory)).toEqual([]);

    const image = join(directory, 'opencode-owner-win32-x64.exe');
    await expect(Promise.all([resolve(), resolve()])).resolves.toEqual([image, image]);
    expect(await readFile(image)).toEqual(bytes);
    expect(await readFile(calls, 'utf8')).toBe('x64\nx64\n');
  });

  it('keeps the checkout builder unused for packaged layouts and incomplete build pins', async () => {
    const { calls, dorkHome, entry } = await devCheckout('x64');
    for (const [url, pins] of [
      [entry('packages', 'cli', 'dist', 'server', 'index.js'), undefined],
      [entry('apps', 'desktop', 'app.asar', 'dist', 'server', 'server-entry.mjs'), undefined],
      [entry('apps', 'server', 'src', 'startup', 'runtimes', 'opencode-sidecar.ts'), {}],
    ] as const) {
      await expect(windowsOwnerResolver(url, 'x64', pins, dorkHome)!()).rejects.toThrow(
        'Missing build digest'
      );
    }
    expect(await readFile(calls, 'utf8')).toBe('');
    expect(await readdir(dorkHome)).toEqual([]);
  });
});
