/** Explicit local build for the test-only inbox addon. Importing starts no work. */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { checkedBytes } from './artifact-files.mjs';
import {
  readWindowsInboxInputs,
  verifyPreparedWindowsInbox,
  windowsInboxManifest,
  windowsInboxSourceRoot,
} from './inbox-artifact.mjs';

const exec = promisify(execFile);
const buildVariables = new Set([
  'allusersprofile',
  'appdata',
  'comspec',
  'localappdata',
  'path',
  'pathext',
  'processor_architecture',
  'programdata',
  'programfiles',
  'programfiles(x86)',
  'programw6432',
  'systemdrive',
  'systemroot',
  'temp',
  'tmp',
  'userprofile',
  'windir',
]);

/** Emit and verify the paired files in a fresh directory claimed by this build. */
export async function emitWindowsInboxArtifact({
  artifact,
  architecture,
  node,
  sources,
  sourceRoot,
  parent,
}) {
  const { manifest, manifestSha256 } = windowsInboxManifest({
    architecture,
    node,
    artifact,
    sources,
  });
  const directory = await mkdtemp(join(await realpath(parent), 'inbox-'));
  try {
    await writeFile(join(directory, 'custody_inbox.node'), artifact, { flag: 'wx' });
    await writeFile(join(directory, 'custody_inbox.json'), manifest, { flag: 'wx' });
    const selection = { architecture, node, directory, manifestSha256 };
    const verified = await verifyPreparedWindowsInbox(selection, sourceRoot);
    return { ...selection, artifactSha256: verified.sha256 };
  } catch (error) {
    await rm(directory, { recursive: true });
    throw error;
  }
}

async function assertLocalNodeInputs(sdk, node) {
  const bytes = await checkedBytes(join(sdk, 'include', 'node', 'node_version.h'), 256 * 1024);
  const header = bytes.toString('utf8');
  const version = ['MAJOR', 'MINOR', 'PATCH']
    .map(
      (part) =>
        header.match(new RegExp('^#define NODE_' + part + '_VERSION\\s+(\\d+)\\s*$', 'm'))?.[1]
    )
    .join('.');
  if (version !== node) throw new Error('The local Node headers do not match the running Node');
  await checkedBytes(join(sdk, 'Release', 'node.lib'), 32 * 1024 * 1024);
}

/** Use the installed Node distribution's node-gyp against an existing local SDK. */
export async function buildWindowsInboxArtifact(nodeSdk) {
  if (process.platform !== 'win32' || !['x64', 'arm64', 'ia32'].includes(process.arch))
    throw new Error('The inbox addon build requires an eligible Windows Node installation');
  if (typeof nodeSdk !== 'string' || !isAbsolute(nodeSdk))
    throw new Error('Supply the absolute directory of the installed local Node development files');
  const sourceRoot = await realpath(windowsInboxSourceRoot());
  const sdk = await realpath(nodeSdk);
  const { arch: architecture } = process;
  const { node } = process.versions;
  await assertLocalNodeInputs(sdk, node);
  const sources = await readWindowsInboxInputs(sourceRoot);
  const gyp = join(
    dirname(process.execPath),
    'node_modules',
    'npm',
    'node_modules',
    'node-gyp',
    'bin',
    'node-gyp.js'
  );
  await checkedBytes(gyp, 256 * 1024);
  const output = join(sourceRoot, 'build');
  const parent = join(output, 'verified');
  await mkdir(parent, { recursive: true });
  const scratch = await mkdtemp(join(await realpath(output), 'inbox-build-'));
  try {
    await Promise.all(
      Object.entries(sources).map(([name, bytes]) =>
        writeFile(join(scratch, name), bytes, { flag: 'wx' })
      )
    );
    await exec(
      process.execPath,
      [
        gyp,
        'rebuild',
        '--release',
        '--nodedir=' + sdk,
        '--target=' + node,
        '--arch=' + architecture,
      ],
      {
        cwd: scratch,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        env: Object.fromEntries(
          Object.entries(process.env).filter(([name]) => buildVariables.has(name.toLowerCase()))
        ),
      }
    );
    if (!isDeepStrictEqual(sources, await readWindowsInboxInputs(sourceRoot)))
      throw new Error('The Windows custody inbox sources changed while building');
    const built = join(scratch, 'build', 'Release', 'custody_inbox.node');
    const artifact = await checkedBytes(built, 8 * 1024 * 1024);
    return await emitWindowsInboxArtifact({
      artifact,
      architecture,
      node,
      sources,
      sourceRoot,
      parent,
    });
  } finally {
    await rm(scratch, { recursive: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [sdk, ...extra] = process.argv.slice(2);
  if (!sdk || extra.length)
    throw new Error(
      'Usage: pnpm --filter @dorkos/test-utils build:run-custody:windows:inbox <local-node-development-directory>'
    );
  const verified = await buildWindowsInboxArtifact(sdk);
  process.stdout.write(JSON.stringify(verified) + '\n');
}
