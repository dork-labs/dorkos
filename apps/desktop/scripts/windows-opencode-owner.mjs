/** Build-time only. Desktop shares the guardian's authored C, never the private test dist. */
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import process from 'node:process';
import { checkedBytes } from '../../../packages/test-utils/src/run-custody/windows/artifact-files.mjs';
import { windowsCustodySha256 } from '../../../packages/test-utils/src/run-custody/windows/build-inputs.mjs';
import {
  buildWindowsOpenCodeOwner,
  windowsOwnerFileNames,
} from '../../../scripts/windows-opencode-owner.mjs';

const { image, receipt } = windowsOwnerFileNames('x64');
const entry = 'server-entry.mjs';
const entryLimit = 64 * 1024 * 1024;
const builds = new WeakMap();

/** Stage only the validated product image and its receipt under dist. */
async function buildOwner(root) {
  const built = await buildWindowsOpenCodeOwner({ architecture: 'x64', scratchRoot: root });
  const server = join(root, 'dist', 'server');
  const scratch = await mkdtemp(join(root, '.opencode-owner-install-'));
  try {
    await writeFile(join(scratch, image), built.artifact, { flag: 'wx' });
    await writeFile(join(scratch, receipt), built.receipt, { flag: 'wx' });
    for (const name of [image, receipt]) await rename(join(scratch, name), join(server, name));
    return {
      image: built.artifactSha256,
      receipt: built.receiptSha256,
      bytes: built.artifact.length,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Prepare only the supported Windows Desktop target, outside ordinary dev builds. */
export async function beforePack({ electronPlatformName, arch, packager }) {
  if (electronPlatformName !== 'win32') return;
  const { Arch } = await import('electron-builder');
  if (arch !== Arch.x64 || process.platform !== 'win32')
    throw new Error('Windows Desktop requires the Windows x64 OpenCode owner build');
  const root = await realpath(packager.projectDir);
  const expected = await buildOwner(root);
  execFileSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/build-server.ts', '--windows-owner-receipt', expected.receipt],
    { cwd: root, stdio: 'inherit' }
  );
  builds.set(packager, {
    ...expected,
    entry: await builtOwnerEntryDigest(root, expected.receipt),
  });
}

/** Bind the original server bundle to the product receipt before ASAR packaging. */
export async function builtOwnerEntryDigest(root, receiptSha256) {
  const bytes = await checkedBytes(join(root, 'dist', 'server', entry), entryLimit);
  if (!/^[a-f0-9]{64}$/.test(receiptSha256) || !bytes.includes(`"${receiptSha256}"`))
    throw new Error('The Windows server bundle is missing its OpenCode owner digest');
  return windowsCustodySha256(bytes);
}

/** Use the ASAR reader that wrote this package, including for the packed receipt bytes. */
export function builderAsar() {
  const load = createRequire(import.meta.url);
  const builder = createRequire(load.resolve('electron-builder/package.json'));
  return createRequire(builder.resolve('app-builder-lib/package.json'))('@electron/asar');
}

/** Check the actual archive and unpacked image against this build's independent hashes. */
export async function checkPackagedOwner(appOutDir, expected) {
  const asar = builderAsar();
  const resources = join(await realpath(appOutDir), 'resources');
  const archive = join(resources, 'app.asar');
  asar.uncache(archive);
  const server = asar.statFile(archive, join('dist', 'server'), false).files;
  if (
    !expected.entry ||
    server?.[entry]?.integrity?.hash !== expected.entry ||
    server[entry].unpacked ||
    server[entry].size > entryLimit ||
    windowsCustodySha256(asar.extractFile(archive, join('dist', 'server', entry), false)) !==
      expected.entry ||
    server[receipt]?.integrity?.hash !== expected.receipt ||
    server[receipt].unpacked ||
    server[receipt].size > 8192 ||
    windowsCustodySha256(asar.extractFile(archive, join('dist', 'server', receipt), false)) !==
      expected.receipt ||
    server[image]?.integrity?.hash !== expected.image ||
    server[image].unpacked !== true
  )
    throw new Error('Packaged OpenCode owner does not match the Windows server build');
  const bytes = await checkedBytes(
    join(resources, 'app.asar.unpacked', 'dist', 'server', image),
    expected.bytes
  );
  if (windowsCustodySha256(bytes) !== expected.image)
    throw new Error('Unpacked OpenCode owner differs from the Windows server build');
}

/** Refuse an incomplete Windows package before electron-builder creates the installer. */
export async function afterPack({ electronPlatformName, packager, appOutDir }) {
  if (electronPlatformName !== 'win32') return;
  const expected = builds.get(packager);
  if (!expected) throw new Error('Missing Windows Desktop OpenCode owner build');
  builds.delete(packager);
  await checkPackagedOwner(appOutDir, expected);
}
