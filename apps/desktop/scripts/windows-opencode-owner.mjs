/** Build-time only. Desktop shares the guardian's authored C, never the private test dist. */
import { Buffer } from 'node:buffer';
import { mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { checkedBytes } from '../../../packages/test-utils/src/run-custody/windows/artifact-files.mjs';
import {
  prepareWindowsCustodyManifest,
  readWindowsCustodySources,
  WINDOWS_CUSTODY_SDK,
  WINDOWS_CUSTODY_SOURCES,
  WINDOWS_CUSTODY_TARGETS,
  windowsCustodySha256,
} from '../../../packages/test-utils/src/run-custody/windows/build-inputs.mjs';

const source = fileURLToPath(
  new URL('../../../packages/test-utils/native/windows-run-custody/', import.meta.url)
);
const target = WINDOWS_CUSTODY_TARGETS.find(({ architecture }) => architecture === 'x64');
const image = 'opencode-owner-win32-x64.exe';
const receipt = 'opencode-owner-win32-x64.json';
const builds = new WeakMap();

/** Stage only the validated product image and its receipt under dist. */
async function buildOwner(root) {
  const { discoverWindowsCustodyToolchain, compileWindowsCustodyConsole } =
    await import('../../../packages/test-utils/src/run-custody/windows/build.mjs');
  const tools = await discoverWindowsCustodyToolchain();
  const sources = await readWindowsCustodySources(source);
  const server = join(root, 'dist', 'server');
  const scratch = await mkdtemp(join(root, '.opencode-owner-'));
  try {
    for (const [name, bytes] of Object.entries(sources))
      await writeFile(join(scratch, name), bytes, { flag: 'wx' });
    const { compiler } = await compileWindowsCustodyConsole(
      tools,
      target,
      scratch,
      WINDOWS_CUSTODY_SOURCES,
      image
    );
    const current = await readWindowsCustodySources(source);
    if (Object.entries(sources).some(([name, bytes]) => !bytes.equals(current[name])))
      throw new Error('OpenCode owner source changed while packaging');

    const artifact = await checkedBytes(join(scratch, image), 8 * 1024 * 1024);
    const { manifest, artifactSha256 } = prepareWindowsCustodyManifest({
      architecture: target.architecture,
      compiler,
      sdk: WINDOWS_CUSTODY_SDK,
      artifact,
      sources,
    });
    // Distinct from the test manifest. Its verifier requires its own exact origin.
    const { origin: sourceOrigin, ...facts } = JSON.parse(manifest);
    const record = Buffer.from(
      JSON.stringify({
        origin: 'dorkos/opencode-owner',
        sourceOrigin,
        ...facts,
        artifactBytes: artifact.length,
      }) + '\n'
    );
    await writeFile(join(scratch, receipt), record, { flag: 'wx' });
    for (const name of [image, receipt]) await rename(join(scratch, name), join(server, name));
    return { image: artifactSha256, receipt: windowsCustodySha256(record), bytes: artifact.length };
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
  builds.set(packager, await buildOwner(await realpath(packager.projectDir)));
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
    !server?.['server-entry.mjs'] ||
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
