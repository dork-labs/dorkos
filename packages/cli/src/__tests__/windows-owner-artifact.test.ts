import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  importWindowsOwnerArtifact,
  windowsOwnerBuildDefines,
} from '../../scripts/release-gate/windows-owner-artifact.mjs';

const locations: string[] = [];
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const native = new URL('../../../test-utils/native/windows-run-custody/', import.meta.url);
const platforms = { x64: 0x8664, arm64: 0xaa64 } as const;
type Architecture = keyof typeof platforms;
const windowsHost = {
  platform: 'win32',
  arch: 'x64',
  build: async () => {
    throw new Error('Unexpected local compiler call');
  },
} as const;

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of locations.splice(0)) await rm(root, { recursive: true, force: true });
});

/** Only the header bytes needed by the verifier. The fixture never runs a native process. */
function header(architecture: Architecture) {
  const bytes = Buffer.alloc(0x80 + 24 + 240);
  bytes.write('MZ');
  bytes.writeUInt32LE(0x80, 0x3c);
  bytes.write('PE\0\0', 0x80);
  bytes.writeUInt16LE(platforms[architecture], 0x84);
  bytes.writeUInt16LE(240, 0x94);
  bytes.writeUInt16LE(2, 0x96);
  bytes.writeUInt16LE(0x20b, 0x98);
  bytes.writeUInt16LE(3, 0x98 + 68);
  return bytes;
}

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cli-windows-owner-')));
  locations.push(root);
  const directory = join(root, 'handoff');
  const serverDirectory = join(root, 'server');
  await mkdir(directory);
  const names = (await readdir(native)).filter((name) => /\.[ch]$/.test(name)).sort();
  const sourceSha256 = Object.fromEntries(
    await Promise.all(
      names.map(async (name) => [name, hash(await readFile(new URL(name, native)))])
    )
  );

  const receipts = Object.fromEntries(
    await Promise.all(
      (Object.keys(platforms) as Architecture[]).map(async (architecture) => {
        const stem = 'opencode-owner-win32-' + architecture;
        const artifact = header(architecture);
        const receipt =
          JSON.stringify({
            origin: 'dorkos/opencode-owner',
            sourceOrigin: 'packages/test-utils/native/windows-run-custody',
            protocolVersion: 1,
            architecture,
            machine: platforms[architecture],
            sourceSha256,
            compiler: '19.44.35211',
            sdk: '10.0.26100.0',
            artifactSha256: hash(artifact),
            artifactBytes: artifact.length,
          }) + '\n';
        await writeFile(join(directory, stem + '.json'), receipt);
        await writeFile(join(directory, stem + '.exe'), artifact);
        return [architecture, hash(receipt)];
      })
    )
  );
  const manifest = JSON.stringify({ version: 1, receipts }) + '\n';
  await writeFile(join(directory, 'windows-owner-handoff.json'), manifest);
  return {
    directory,
    serverDirectory,
    manifestSha256: hash(manifest),
    receipts,
  };
}

it('stages the two exact receipt and image pairs and returns their embedded pins', async () => {
  const { receipts, ...input } = await fixture();
  vi.stubEnv('DORKOS_WINDOWS_OWNER_ARTIFACT_DIRECTORY', input.directory);
  vi.stubEnv('DORKOS_WINDOWS_OWNER_ARTIFACT_SHA256', undefined);
  await expect(windowsOwnerBuildDefines(input.serverDirectory, windowsHost)).rejects.toThrow(
    /requires both/
  );
  vi.stubEnv('DORKOS_WINDOWS_OWNER_ARTIFACT_SHA256', input.manifestSha256);
  const defines = await windowsOwnerBuildDefines(input.serverDirectory, windowsHost);
  expect(JSON.parse(defines.__OPENCODE_OWNER_RECEIPTS__)).toEqual(receipts);
  const paths = await readdir(input.serverDirectory);
  expect(paths).toHaveLength(4);
  for (const name of paths)
    expect(await readFile(join(input.serverDirectory, name))).toEqual(
      await readFile(join(input.directory, name))
    );
});

it.each(['x64', 'arm64'] as const)(
  'builds and pins only the local Windows %s pair',
  async (arch) => {
    vi.stubEnv('DORKOS_WINDOWS_OWNER_ARTIFACT_DIRECTORY', undefined);
    vi.stubEnv('DORKOS_WINDOWS_OWNER_ARTIFACT_SHA256', undefined);
    const { directory, serverDirectory, receipts } = await fixture();
    const stem = 'opencode-owner-win32-' + arch;
    const artifact = await readFile(join(directory, stem + '.exe'));
    const receipt = await readFile(join(directory, stem + '.json'));
    const build = vi.fn(async () => ({ artifact, receipt, receiptSha256: hash(receipt) }));
    const defines = await windowsOwnerBuildDefines(serverDirectory, {
      platform: 'win32',
      arch,
      build,
    });
    expect(build).toHaveBeenCalledExactlyOnceWith({
      architecture: arch,
      scratchRoot: serverDirectory,
    });
    expect(JSON.parse(defines.__OPENCODE_OWNER_RECEIPTS__)).toEqual({ [arch]: receipts[arch] });
    expect(await readdir(serverDirectory)).toHaveLength(2);
    expect(await readFile(join(serverDirectory, stem + '.exe'))).toEqual(artifact);
    expect(await readFile(join(serverDirectory, stem + '.json'))).toEqual(receipt);
  }
);

it('leaves other development hosts alone and propagates a Windows build failure', async () => {
  vi.stubEnv('DORKOS_WINDOWS_OWNER_ARTIFACT_DIRECTORY', undefined);
  vi.stubEnv('DORKOS_WINDOWS_OWNER_ARTIFACT_SHA256', undefined);
  const { serverDirectory } = await fixture();
  for (const platform of ['darwin', 'linux'] as const)
    expect(await windowsOwnerBuildDefines(serverDirectory, { ...windowsHost, platform })).toEqual(
      {}
    );
  expect(await windowsOwnerBuildDefines(serverDirectory, { ...windowsHost, arch: 'ia32' })).toEqual(
    {}
  );
  await expect(readdir(serverDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(windowsOwnerBuildDefines(serverDirectory, windowsHost)).rejects.toThrow(/compiler/);
  expect(await readdir(serverDirectory)).toEqual([]);
});

it('leaves the package untouched when either architecture does not match the producer', async () => {
  const input = await fixture();
  vi.stubEnv('DORKOS_WINDOWS_OWNER_ARTIFACT_DIRECTORY', input.directory);
  vi.stubEnv('DORKOS_WINDOWS_OWNER_ARTIFACT_SHA256', 'a'.repeat(64));
  await expect(windowsOwnerBuildDefines(input.serverDirectory, windowsHost)).rejects.toThrow(
    /producer manifest/
  );
  await writeFile(join(input.directory, 'opencode-owner-win32-arm64.exe'), header('x64'));
  await expect(importWindowsOwnerArtifact(input)).rejects.toThrow(/architecture/);
  await expect(readdir(input.serverDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
});
